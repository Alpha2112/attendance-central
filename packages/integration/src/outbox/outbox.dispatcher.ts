import { type DatabaseClient, DatabaseHealthIndicator } from '@attendance/database';
import { type KafkaProducer } from '@attendance/kafka';
import { KAFKA_TOPICS } from '@attendance/contracts';
import {
  WebhookDispatcher,
  type IntegrationSubscriptionDetails,
} from '../webhook/webhook.dispatcher.js';
import { type AppLogger } from '@attendance/logging';
import { randomUUID } from 'node:crypto';
import {
  type DeliveryPauseRow,
  loadDeliveryPauseRows,
  pausedOrganizationIds,
} from './delivery-pause.js';

export interface OutboxRow {
  id: number;
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  organization_id: number | null;
  payload: string | Record<string, unknown>;
  status: string;
  attempt_count: number;
  dispatch_error_count?: number;
}

/**
 * Receiver statuses whose events are HELD (kept PENDING, delivered on resume).
 * DISABLED/REVOKED receivers are switched off for good: their events are not kept.
 */
export const HELD_INTEGRATION_STATUSES = ['PAUSED', 'PENDING'] as const;

/** How long a held event waits before it is re-checked (mixed active/held org). */
export const HELD_RECHECK_MS = 120_000;

/**
 * Claim-time exclusion: an organization whose ONLY receivers are held (paused /
 * pending) has nothing deliverable right now, so its events are not claimed at
 * all — no churn, no attempts burned — and flow as soon as one is ACTIVE again.
 * Folded into the claim UPDATE (correlated on outbox_events.organization_id) so
 * it costs no extra round trip and is evaluated atomically with the claim.
 */
const HELD_ONLY_ORG_CLAUSE = `
       AND NOT (
         organization_id IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM integrations hi
           JOIN integration_subscriptions hs ON hs.integration_id = hi.id AND hs.status = 'ACTIVE'
           WHERE hi.organization_id = outbox_events.organization_id
             AND hi.status IN ('PAUSED', 'PENDING'))
         AND NOT EXISTS (
           SELECT 1 FROM integrations ai
           JOIN integration_subscriptions asub ON asub.integration_id = ai.id AND asub.status = 'ACTIVE'
           WHERE ai.organization_id = outbox_events.organization_id
             AND ai.status = 'ACTIVE'))`;

export class OutboxDispatcher {
  private isRunning = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly webhookDispatcher: WebhookDispatcher;
  /** Visibility timeout: a CLAIMED row untouched for longer is reaped → PENDING. */
  private readonly claimTimeoutMs: number;
  /**
   * REL-C poison-pill cap: max consecutive INFRASTRUCTURE errors (unparseable
   * payload, persistent subscriber-lookup failure) before an event is moved to
   * FAILED + DLQ instead of being retried forever. This is independent of the
   * per-webhook retryLimit (which already caps delivery failures).
   */
  private readonly maxDispatchErrors: number;

  constructor(
    private readonly db: DatabaseClient,
    private readonly kafkaProducer?: KafkaProducer,
    private readonly logger?: AppLogger,
    claimTimeoutMs = 120_000,
    maxDispatchErrors = 20,
  ) {
    this.webhookDispatcher = new WebhookDispatcher(db, logger);
    this.claimTimeoutMs = claimTimeoutMs;
    this.maxDispatchErrors = maxDispatchErrors;
  }

  /** Last successful delivery-pause row lookup (fallback for a transient failure). */
  private lastPauseRows: { rows: DeliveryPauseRow[]; at: number } | null = null;

  /**
   * Organizations whose delivery is paused. On a lookup failure the last good
   * subscription ROWS are reused for up to `PAUSE_CACHE_MAX_AGE_MS` and the rule
   * is re-applied at the CURRENT time — so a subscription that expires during
   * the outage is still paused on time; only an admin plan/override edit made
   * during the window can be missed. Beyond that window (or with no prior
   * result) the error propagates and this poll claims nothing — never a lost
   * event, and the outage can't silently extend a paused tenant's delivery.
   */
  private async pausedOrganizations(): Promise<number[]> {
    try {
      const rows = await loadDeliveryPauseRows(this.db);
      this.lastPauseRows = { rows, at: Date.now() };
      return pausedOrganizationIds(rows);
    } catch (err: unknown) {
      const cached = this.lastPauseRows;
      if (cached && Date.now() - cached.at <= OutboxDispatcher.PAUSE_CACHE_MAX_AGE_MS) {
        const ids = pausedOrganizationIds(cached.rows);
        this.logger?.warn(
          {
            error: err instanceof Error ? err.message : String(err),
            cachedAgeMs: Date.now() - cached.at,
            pausedOrganizations: ids.length,
          },
          'Delivery-pause lookup failed — re-evaluating the last known subscriptions',
        );
        return ids;
      }
      throw err;
    }
  }

  /** How long a cached paused set may stand in for a failed lookup. */
  // Kept short on purpose: during the window an admin plan/override edit isn't
  // seen (time-based expiry still is — rows are re-evaluated at the current time).
  public static readonly PAUSE_CACHE_MAX_AGE_MS = 60_000;

  /**
   * Returns CLAIMED rows whose claim has gone stale (the instance that claimed them
   * crashed or hung past the visibility timeout) to PENDING so they are redelivered.
   * Safe to run every poll — it normally affects zero rows.
   */
  private async reapStaleClaims(): Promise<void> {
    const timeoutSec = Math.ceil(this.claimTimeoutMs / 1000);
    await this.db.query(
      `UPDATE outbox_events
       SET status = 'PENDING', claim_token = NULL, claimed_at = NULL
       WHERE status = 'CLAIMED' AND claimed_at < DATE_SUB(NOW(6), INTERVAL ? SECOND)`,
      [timeoutSec],
    );
  }

  /**
   * Processes a single batch of pending outbox events.
   */
  public async processBatch(limit = 20): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    errored: number;
    held: number;
  }> {
    // 1. Return any stale claims (crashed instances) to PENDING first.
    await this.reapStaleClaims();

    // 2. Organizations whose tenant's webhook delivery is PAUSED (subscription
    //    expired, or plan lacks `webhooks`). Their events are left out of the claim
    //    so they stay PENDING — never marked PUBLISHED by the zero-subscriber path,
    //    no attempt burned — and flush automatically once the tenant is usable again.
    //    A failed lookup reuses the last good result briefly, else throws: this
    //    poll then claims nothing and the next one retries.
    const paused = await this.pausedOrganizations();
    const pausedClause =
      paused.length > 0
        ? ` AND (organization_id IS NULL OR organization_id NOT IN (${paused.map(() => '?').join(', ')}))`
        : '';

    // 3. Atomically CLAIM a batch for THIS instance. Two concurrent dispatchers
    //    (k8s replicas) cannot claim the same row: InnoDB row-locks each UPDATE, so
    //    the second poller re-evaluates the WHERE and skips rows already CLAIMED —
    //    preventing double-dispatch without holding locks across the HTTP delivery.
    const claimToken = randomUUID();
    await this.db.query(
      `UPDATE outbox_events
       SET status = 'CLAIMED', claim_token = ?, claimed_at = NOW(6)
       WHERE status = 'PENDING' AND available_at <= NOW(6)${pausedClause}${HELD_ONLY_ORG_CLAUSE}
       ORDER BY available_at ASC, id ASC
       LIMIT ?`,
      [claimToken, ...paused, limit],
    );

    // 4. Fetch only the rows this instance just claimed.
    const rows = (await this.db.query(
      `SELECT id, event_id, event_type, aggregate_type, aggregate_id, organization_id, payload, status, attempt_count, dispatch_error_count
       FROM outbox_events
       WHERE claim_token = ?
       ORDER BY available_at ASC, id ASC`,
      [claimToken],
    )) as OutboxRow[];

    const outboxRows: OutboxRow[] = Array.isArray(rows) ? rows : [];
    let succeeded = 0;
    let failed = 0;
    let heldCount = 0;

    let errored = 0;

    for (const row of outboxRows) {
      // Process each event defensively. An infrastructure error (subscriber lookup
      // failed, malformed payload, DB blip) must NEVER finalize the event as
      // published — we leave it PENDING so the next poll retries it. Finalizing on
      // error is the classic silent-data-loss trap this guard closes.
      try {
        const payloadObj = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        const eventType = row.event_type;

        // Find active subscriptions for this event type, scoped to the event's
        // organization, then keep only those whose filter rules match the event.
        const allSubscribers = await this.getSubscribers(eventType, row.organization_id);
        const subscribers = allSubscribers.filter((s) =>
          this.matchesFilter(s.filterRules, payloadObj),
        );

        if (subscribers.length === 0) {
          // Genuinely no external webhooks registered for this event — publish.
          // (Reached only when the subscriber lookup SUCCEEDED and returned none;
          // a failed lookup throws and is caught below, leaving the row pending.)
          await this.db.query(
            `UPDATE outbox_events SET status = 'PUBLISHED', published_at = NOW(6), claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [row.id],
          );
          succeeded++;
          continue;
        }

        // Receivers that already got this event (an earlier pass, a partial
        // failure, or a manual resend) are not sent it again.
        const delivered = await this.deliveredIntegrationIds(row.event_id);
        const pending = subscribers.filter((s) => !delivered.has(Number(s.id)));
        if (pending.length === 0) {
          await this.db.query(
            `UPDATE outbox_events SET status = 'PUBLISHED', published_at = NOW(6), claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [row.id],
          );
          succeeded++;
          continue;
        }
        // A paused receiver's copy is HELD: deliver to the active ones now and
        // keep the event until the paused one is resumed.
        const held = pending.filter((s) => s.deliveryHeld);
        const deliverable = pending.filter((s) => !s.deliveryHeld);

        let allSucceeded = true;
        let earliestNextRetry: Date | undefined;

        for (const subscriber of deliverable) {
          const attempt = (row.attempt_count || 0) + 1;
          // Build the delivered payload from this integration's optional identifiers
          // (depends on the subscription setting). organizationId falls back to the
          // event's own org when not overridden; tenantId is included only when set.
          const subPayload: Record<string, unknown> = { ...payloadObj };
          if (subscriber.payloadOrganizationId != null && subscriber.payloadOrganizationId !== '') {
            subPayload['organizationId'] = subscriber.payloadOrganizationId;
          }
          if (subscriber.tenantId != null && subscriber.tenantId !== '') {
            subPayload['tenantId'] = subscriber.tenantId;
          }
          const result = await this.webhookDispatcher.dispatch(
            subscriber,
            row.event_id,
            subPayload,
            attempt,
          );

          if (!result.success) {
            allSucceeded = false;
            if (
              result.nextRetryAt &&
              (!earliestNextRetry || result.nextRetryAt < earliestNextRetry)
            ) {
              earliestNextRetry = result.nextRetryAt;
            }
          }
        }

        if (allSucceeded && held.length > 0) {
          // Not a failure and no attempt burned: re-checked later, and delivered
          // once the paused receiver is ACTIVE again.
          await this.db.query(
            `UPDATE outbox_events SET status = 'PENDING', available_at = DATE_ADD(NOW(6), INTERVAL ? SECOND), last_error = 'Held: receiver paused', claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [Math.round(HELD_RECHECK_MS / 1000), row.id],
          );
          heldCount++;
        } else if (allSucceeded) {
          await this.db.query(
            `UPDATE outbox_events SET status = 'PUBLISHED', published_at = NOW(6), attempt_count = attempt_count + 1, claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [row.id],
          );
          succeeded++;
        } else if (earliestNextRetry) {
          // Release the claim and return to PENDING with a future available_at so the
          // next poll (any instance) re-claims it after the backoff.
          await this.db.query(
            `UPDATE outbox_events SET status = 'PENDING', available_at = ?, attempt_count = attempt_count + 1, last_error = 'Webhook delivery failed, scheduled retry', claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [earliestNextRetry, row.id],
          );
          failed++;
        } else {
          // Permanent failure / retry limit exceeded
          await this.db.query(
            `UPDATE outbox_events SET status = 'FAILED', attempt_count = attempt_count + 1, last_error = 'Max retries exceeded', claim_token = NULL, claimed_at = NULL WHERE id = ?`,
            [row.id],
          );
          failed++;

          // Emit to DLQ
          if (this.kafkaProducer) {
            await this.kafkaProducer.publish({
              topic: KAFKA_TOPICS.DEAD_LETTER_QUEUE,
              key: `outbox:${row.event_id}`,
              value: {
                dlqId: randomUUID(),
                failedAt: new Date().toISOString(),
                sourceTopic: 'outbox_events',
                reason: 'INTEGRATION_DISPATCH_EXHAUSTED',
                errorMessage: 'Max retry attempts exceeded across integration subscribers',
                payload: payloadObj,
              },
            });
          }
        }
      } catch (err: unknown) {
        // An INFRASTRUCTURE error (subscriber lookup failed, unparseable payload,
        // DB blip). Never finalize as PUBLISHED. Normally we release the claim and
        // leave the row PENDING so the next poll retries it. But REL-C: a row that
        // throws on EVERY attempt (a poison pill — e.g. permanently malformed
        // payload) must not retry forever; after maxDispatchErrors consecutive
        // errors we move it to FAILED + DLQ so it stops burning poll cycles.
        errored++;
        const errMsg = err instanceof Error ? err.message : String(err);
        const nextErrorCount = (row.dispatch_error_count || 0) + 1;
        try {
          if (nextErrorCount >= this.maxDispatchErrors) {
            await this.db.query(
              `UPDATE outbox_events
               SET status = 'FAILED', dispatch_error_count = ?, last_error = ?, claim_token = NULL, claimed_at = NULL
               WHERE id = ?`,
              [nextErrorCount, `Dispatch error cap exceeded: ${errMsg}`.slice(0, 1000), row.id],
            );
            if (this.kafkaProducer) {
              await this.kafkaProducer.publish({
                topic: KAFKA_TOPICS.DEAD_LETTER_QUEUE,
                key: `outbox:${row.event_id}`,
                value: {
                  dlqId: randomUUID(),
                  failedAt: new Date().toISOString(),
                  sourceTopic: 'outbox_events',
                  reason: 'DISPATCH_ERROR_CAP_EXCEEDED',
                  errorMessage: errMsg,
                  payload: this.safePayload(row.payload),
                },
              });
            }
            this.logger?.error(
              { eventId: row.event_id, outboxId: row.id, errorCount: nextErrorCount },
              'Outbox event exceeded dispatch-error cap — moved to FAILED + DLQ (poison pill)',
            );
          } else {
            await this.db.query(
              `UPDATE outbox_events
               SET status = 'PENDING', dispatch_error_count = ?, claim_token = NULL, claimed_at = NULL
               WHERE id = ?`,
              [nextErrorCount, row.id],
            );
            this.logger?.error(
              {
                eventId: row.event_id,
                outboxId: row.id,
                errorCount: nextErrorCount,
                error: errMsg,
              },
              'Outbox event processing error — claim released, left PENDING for retry (not published)',
            );
          }
        } catch {
          /* reaper will recover the claim after the visibility timeout */
        }
      }
    }

    return { processed: outboxRows.length, succeeded, failed, errored, held: heldCount };
  }

  /**
   * Starts background outbox polling loop.
   */
  /** Set once the database is confirmed migrated to this build (never regresses). */
  private schemaReady = false;
  private schemaCheckedAt = 0;
  /** While the schema is behind, how often the loop re-checks it. */
  public static readonly SCHEMA_RECHECK_MS = 30_000;

  /**
   * Long-running loop gate: while the database is behind the code (a deploy that
   * skipped `pnpm migrate:up`), dispatch is HELD — nothing is claimed, so events
   * stay PENDING and are delivered once the migration lands (no loss, no
   * half-working delivery against a missing column). Re-checked every
   * SCHEMA_RECHECK_MS; once current it is not checked again.
   */
  private async schemaGate(): Promise<boolean> {
    if (this.schemaReady) return true;
    if (
      this.schemaCheckedAt !== 0 &&
      Date.now() - this.schemaCheckedAt < OutboxDispatcher.SCHEMA_RECHECK_MS
    ) {
      return false;
    }
    this.schemaCheckedAt = Date.now();
    const res = await new DatabaseHealthIndicator(this.db).checkSchema();
    if (res.status === 'up') {
      this.schemaReady = true;
      return true;
    }
    this.logger?.error(
      { required: res.required, error: res.error },
      'Outbox dispatch HELD: database schema is behind this build (events stay PENDING)',
    );
    return false;
  }

  public start(pollIntervalMs = 3000): void {
    if (this.isRunning) return;
    this.isRunning = true;

    const loop = async () => {
      if (!this.isRunning) return;
      try {
        if (await this.schemaGate()) await this.processBatch(25);
      } catch (err: unknown) {
        this.logger?.error(
          { error: err instanceof Error ? err.message : String(err) },
          'Outbox batch processing error',
        );
      } finally {
        if (this.isRunning) {
          this.pollTimer = setTimeout(loop, pollIntervalMs);
        }
      }
    };

    loop().catch(() => {});
  }

  /**
   * Stops background polling.
   */
  public stop(): void {
    this.isRunning = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async getSubscribers(
    eventType: string,
    organizationId?: number | null,
  ): Promise<IntegrationSubscriptionDetails[]> {
    // NOTE: this intentionally does NOT swallow errors. A failed subscriber lookup
    // must propagate so the caller leaves the event PENDING (retried), rather than
    // treating the failure as "zero subscribers" and finalizing it as published.
    // ACTIVE receivers get the event; PAUSED/PENDING ones are returned flagged
    // `deliveryHeld` so the event is KEPT for them (never published past them).
    const conditions = [
      `s.event_type = ?`,
      `s.status = 'ACTIVE'`,
      `i.status IN ('ACTIVE', ${HELD_INTEGRATION_STATUSES.map((st) => `'${st}'`).join(', ')})`,
    ];
    const params: unknown[] = [eventType];
    // Scope delivery to the event's company so one tenant's punches never reach
    // another tenant's endpoints. An event with NO organization (legacy/unscoped)
    // must never be broadcast to tenant receivers: it only goes to platform-level
    // receivers that themselves belong to no tenant (tenant_id IS NULL). With
    // none, it follows the normal zero-subscriber path.
    if (organizationId !== undefined && organizationId !== null) {
      conditions.push(`i.organization_id = ?`);
      params.push(organizationId);
    } else {
      conditions.push(`i.tenant_id IS NULL`);
    }

    const rows = (await this.db.query(
      `SELECT i.id, i.status, i.signing_key_ref, i.organization_id, i.payload_tenant_id, i.payload_organization_id, i.name, i.target_type, i.endpoint_url,
              i.auth_type, i.secret_reference, i.retry_limit, i.timeout_ms, s.filter_rules
       FROM integrations i
       INNER JOIN integration_subscriptions s ON s.integration_id = i.id
       WHERE ${conditions.join(' AND ')}`,
      params,
    )) as Array<{
      id: number;
      status?: string;
      signing_key_ref: string | null;
      organization_id: string;
      payload_tenant_id: string | null;
      payload_organization_id: string | null;
      name: string;
      target_type: string;
      endpoint_url: string;
      auth_type: string;
      secret_reference: string;
      retry_limit?: number;
      timeout_ms?: number;
      filter_rules?: Record<string, unknown> | string | null;
    }>;

    if (!Array.isArray(rows)) return [];

    return rows.map((r) => ({
      id: r.id,
      signingKeyRef: r.signing_key_ref ?? null,
      organizationId: r.organization_id,
      tenantId: r.payload_tenant_id ?? null,
      payloadOrganizationId: r.payload_organization_id ?? null,
      name: r.name,
      targetType: r.target_type,
      endpointUrl: r.endpoint_url,
      authType: r.auth_type,
      secretReference: r.secret_reference,
      retryLimit: r.retry_limit || 5,
      timeoutMs: r.timeout_ms || 10000,
      // A single malformed filter ruleset must not throw the whole lookup; treat
      // an unparseable rule as "no filter" (matches everything) rather than losing
      // the subscriber. Genuine DB errors above still propagate.
      filterRules: this.parseFilterRules(r.filter_rules),
      deliveryHeld: r.status !== undefined && r.status !== 'ACTIVE',
    }));
  }

  /** Receivers that already have a successful delivery of this event. */
  private async deliveredIntegrationIds(eventId: string): Promise<Set<number>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT integration_id FROM delivery_attempts
        WHERE outbox_event_id = ? AND status = 'SUCCESS'`,
      [eventId],
    )) as Array<{ integration_id?: number | string }>;
    const ids = new Set<number>();
    for (const r of Array.isArray(rows) ? rows : []) {
      const id = Number(r?.integration_id);
      if (Number.isFinite(id) && id > 0) ids.add(id);
    }
    return ids;
  }

  /**
   * Best-effort payload for the DLQ record when an event is a poison pill. The
   * payload may be the very thing that could not be parsed, so never throw: return
   * the parsed object when possible, else the raw string under a wrapper.
   */
  private safePayload(payload: string | Record<string, unknown>): unknown {
    if (typeof payload !== 'string') return payload;
    try {
      return JSON.parse(payload);
    } catch {
      return { _unparseable: true, raw: payload.slice(0, 2000) };
    }
  }

  /** Safely parse a subscription's filter_rules JSON; null (match-all) on bad JSON. */
  private parseFilterRules(
    raw: Record<string, unknown> | string | null | undefined,
  ): Record<string, unknown> | null {
    if (raw == null) return null;
    if (typeof raw !== 'string') return raw;
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.logger?.warn({ filterRules: raw }, 'Ignoring malformed subscription filter_rules');
      return null;
    }
  }

  /**
   * Returns true when a subscription's filter rules match the event payload.
   * Supported keys (all optional, ANDed together):
   *   - branchId:   number | string | array — matches payload.branchId
   *   - deviceCode: string | array           — matches payload.deviceId (device code)
   *   - punchType:  string | array           — matches payload.punchType
   * An empty/absent ruleset matches everything.
   */
  private matchesFilter(
    rules: Record<string, unknown> | null | undefined,
    payload: Record<string, unknown>,
  ): boolean {
    if (!rules || Object.keys(rules).length === 0) return true;

    const matchOne = (ruleValue: unknown, eventValue: unknown): boolean => {
      if (ruleValue === undefined || ruleValue === null) return true;
      const candidates = Array.isArray(ruleValue) ? ruleValue : [ruleValue];
      return candidates.map((v) => String(v)).includes(String(eventValue));
    };

    if ('branchId' in rules && !matchOne(rules['branchId'], payload['branchId'])) return false;
    if ('deviceCode' in rules && !matchOne(rules['deviceCode'], payload['deviceId'])) return false;
    if ('punchType' in rules && !matchOne(rules['punchType'], payload['punchType'])) return false;
    return true;
  }
}
