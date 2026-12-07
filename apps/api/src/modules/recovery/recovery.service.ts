/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { DatabaseClient } from '@attendance/database';
import { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { WebhookDispatcher, type IntegrationSubscriptionDetails } from '@attendance/integration';
import {
  type DeliveryStats,
  type DeliveryListResult,
  type DeliveryRecord,
  type DeliveryStatus,
  type DeliveryDetail,
  type RedeliverResult,
  type RedeliverRowResult,
} from './dto/recovery.dto.js';

import { type TenantContext } from '../auth/auth.types.js';
import { tenantScope, activeTenantScope } from '../auth/tenant-scope.js';

export interface DeliveryFilters {
  status?: string; // delivered | failed | retrying | pending
  search?: string;
  integrationId?: number;
  from?: string; // YYYY-MM-DD
  to?: string;
  punchType?: string;
  method?: string; // AUTOMATIC | MANUAL
  minAttempts?: number;
  errorType?: string; // 4xx | 5xx | network | none
  limit?: number;
  offset?: number;
}

/**
 * Punch Log Recovery — read-only delivery monitoring + safe manual re-delivery.
 * It never mutates attendance_logs or outbox_events; every resend reuses the
 * existing WebhookDispatcher (same signing + success criteria) and is recorded
 * as a MANUAL delivery_attempts row, so automatic retries are never disturbed.
 */
@Injectable()
export class RecoveryService {
  private readonly dispatcher: WebhookDispatcher;

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
  ) {
    this.dispatcher = new WebhookDispatcher(this.db, this.logger);
  }

  // --------------------------------------------------------------------------
  // Stats
  // --------------------------------------------------------------------------

  public async getStats(
    from?: string,
    to?: string,
    tenant?: TenantContext,
  ): Promise<DeliveryStats> {
    const range: string[] = [];
    const params: unknown[] = [];
    if (from) {
      range.push('g.last_attempt_at >= ?');
      params.push(`${from} 00:00:00`);
    }
    if (to) {
      range.push('g.last_attempt_at <= ?');
      params.push(`${to} 23:59:59`);
    }
    // Tenant isolation: only count deliveries to the caller's own receivers.
    const scope = tenant ? tenantScope(tenant, 'i.tenant_id') : { clause: '', params: [] };
    if (scope.clause) {
      range.push(scope.clause);
      params.push(...scope.params);
    }
    const where = range.length ? `WHERE ${range.join(' AND ')}` : '';

    // Tiles summarise the SAME unit the table lists: one delivery record per
    // (event × receiver), taken from delivery_attempts. A record is DELIVERED if
    // it has any SUCCESS attempt (automatic or MANUAL recovery) — so the tiles
    // stay in exact agreement with the rows and update the moment a failed punch
    // is recovered, without ever touching the outbox.
    const rows = (await this.db.query<any[]>(
      `SELECT
         COUNT(*) AS total,
         SUM(g.has_success) AS delivered,
         SUM(CASE WHEN g.has_success = 0 AND latest.status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN g.has_success = 0 AND latest.status = 'RETRYABLE' THEN 1 ELSE 0 END) AS retrying,
         SUM(CASE WHEN g.has_success = 0 AND latest.status NOT IN ('FAILED','RETRYABLE') THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN g.has_success = 0 THEN 1 ELSE 0 END) AS never_delivered,
         SUM(CASE WHEN g.manual_recovered = 1 THEN 1 ELSE 0 END) AS recovered
       FROM (
         SELECT outbox_event_id AS event_id, integration_id,
                MAX(created_at) AS last_attempt_at,
                MAX(status = 'SUCCESS') AS has_success,
                MAX(status = 'SUCCESS' AND trigger_source = 'MANUAL') AS manual_recovered,
                MAX(id) AS latest_id
         FROM delivery_attempts
         GROUP BY outbox_event_id, integration_id
       ) g
       JOIN delivery_attempts latest ON latest.id = g.latest_id
       JOIN integrations i ON i.id = g.integration_id
       ${where}`,
      params,
    )) as any[];
    const agg = rows[0] ?? {};

    return {
      totalEvents: Number(agg.total ?? 0),
      delivered: Number(agg.delivered ?? 0),
      failed: Number(agg.failed ?? 0),
      pending: Number(agg.pending ?? 0),
      retrying: Number(agg.retrying ?? 0),
      neverDelivered: Number(agg.never_delivered ?? 0),
      manuallyRecovered: Number(agg.recovered ?? 0),
    };
  }

  // --------------------------------------------------------------------------
  // List (per event × receiver, latest attempt)
  // --------------------------------------------------------------------------

  public async listDeliveries(
    filters: DeliveryFilters,
    tenant?: TenantContext,
  ): Promise<DeliveryListResult> {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const where: string[] = [];
    const params: unknown[] = [];

    // Tenant isolation: only the caller's own receivers' deliveries (the base
    // query already JOINs integrations i).
    if (tenant) {
      const scope = tenantScope(tenant, 'i.tenant_id');
      if (scope.clause) {
        where.push(scope.clause);
        params.push(...scope.params);
      }
    }

    if (filters.integrationId) {
      where.push('g.integration_id = ?');
      params.push(filters.integrationId);
    }
    if (filters.minAttempts) {
      where.push('g.attempt_count >= ?');
      params.push(filters.minAttempts);
    }
    if (filters.method) {
      where.push('latest.trigger_source = ?');
      params.push(filters.method.toUpperCase());
    }
    if (filters.punchType) {
      where.push('a.punch_type = ?');
      params.push(filters.punchType.toUpperCase());
    }
    if (filters.from) {
      where.push('g.last_attempt_at >= ?');
      params.push(`${filters.from} 00:00:00`);
    }
    if (filters.to) {
      where.push('g.last_attempt_at <= ?');
      params.push(`${filters.to} 23:59:59`);
    }
    if (filters.status) {
      const s = filters.status.toLowerCase();
      if (s === 'delivered') where.push('g.has_success = 1');
      else if (s === 'failed') where.push("g.has_success = 0 AND latest.status = 'FAILED'");
      else if (s === 'retrying') where.push("g.has_success = 0 AND latest.status = 'RETRYABLE'");
      else if (s === 'pending')
        where.push("g.has_success = 0 AND latest.status NOT IN ('FAILED','RETRYABLE')");
      // "Never delivered" = any record that has never successfully delivered to
      // its receiver (the recoverable union of failed + retrying + pending).
      else if (s === 'neverdelivered') where.push('g.has_success = 0');
    }
    if (filters.errorType) {
      const e = filters.errorType.toLowerCase();
      if (e === '4xx') where.push('latest.http_status_code BETWEEN 400 AND 499');
      else if (e === '5xx') where.push('latest.http_status_code >= 500');
      else if (e === 'network')
        where.push('(latest.http_status_code IS NULL AND latest.status <> ' + "'SUCCESS')");
    }
    if (filters.search) {
      const like = `%${filters.search}%`;
      where.push(
        `(a.employee_id LIKE ? OR d.device_code LIKE ? OR g.event_id LIKE ? OR i.name LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(m.metadata, '$.employeeName')) LIKE ?)`,
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const baseFrom = `
      FROM (
        SELECT outbox_event_id AS event_id, integration_id,
               COUNT(*) AS attempt_count,
               MAX(created_at) AS last_attempt_at,
               MAX(status = 'SUCCESS') AS has_success,
               MAX(status = 'SUCCESS' AND trigger_source = 'MANUAL') AS manual_recovered,
               MAX(id) AS latest_id
        FROM delivery_attempts
        GROUP BY outbox_event_id, integration_id
      ) g
      JOIN delivery_attempts latest ON latest.id = g.latest_id
      JOIN integrations i ON i.id = g.integration_id
      LEFT JOIN attendance_logs a ON a.event_fingerprint = g.event_id
      LEFT JOIN devices d ON d.id = a.device_id
      LEFT JOIN device_employee_mappings m
        ON (m.device_id = a.device_id AND m.external_employee_id = a.employee_id)
      ${whereSql}
    `;

    const countRows = (await this.db.query<any[]>(
      `SELECT COUNT(*) AS n ${baseFrom}`,
      params,
    )) as Array<{ n: number }>;
    const total = Number(countRows[0]?.n ?? 0);

    const rows = (await this.db.query<any[]>(
      `SELECT
         g.event_id, g.integration_id, g.attempt_count, g.last_attempt_at,
         g.has_success, g.manual_recovered,
         latest.status AS latest_status, latest.http_status_code AS latest_http,
         latest.error_message AS latest_error, latest.trigger_source AS latest_trigger,
         i.name AS receiver_name, i.endpoint_url AS receiver_url, i.status AS receiver_status,
         a.employee_id, a.vendor, a.punch_type, a.punch_time_utc,
         d.device_code, m.metadata AS mapping_metadata
       ${baseFrom}
       ORDER BY g.last_attempt_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    )) as any[];

    const items: DeliveryRecord[] = rows.map((r) => {
      let meta: Record<string, unknown> = {};
      if (r.mapping_metadata) {
        meta =
          typeof r.mapping_metadata === 'string'
            ? JSON.parse(r.mapping_metadata)
            : r.mapping_metadata;
      }
      let status: DeliveryStatus;
      if (Number(r.has_success) === 1) status = 'DELIVERED';
      else if (r.latest_status === 'FAILED') status = 'FAILED';
      else if (r.latest_status === 'RETRYABLE') status = 'RETRYING';
      else status = 'PENDING';
      return {
        eventId: r.event_id,
        integrationId: r.integration_id,
        receiverName: r.receiver_name || `Integration #${r.integration_id}`,
        receiverUrl: r.receiver_url || '',
        receiverStatus: r.receiver_status || 'UNKNOWN',
        status,
        manuallyRecovered: Number(r.manual_recovered) === 1,
        attemptCount: Number(r.attempt_count ?? 0),
        lastAttemptAt: r.last_attempt_at ? new Date(r.last_attempt_at).toISOString() : null,
        lastHttpStatus: r.latest_http != null ? Number(r.latest_http) : null,
        lastError: r.latest_error || null,
        lastTrigger: r.latest_trigger || 'AUTOMATIC',
        employeeId: r.employee_id || null,
        employeeName: (meta['employeeName'] as string) || null,
        department: (meta['department'] as string) || null,
        deviceCode: r.device_code || null,
        vendor: r.vendor || null,
        punchType: r.punch_type || null,
        punchTime: r.punch_time_utc ? new Date(r.punch_time_utc).toISOString() : null,
      };
    });

    return { items, total };
  }

  // --------------------------------------------------------------------------
  // Detail (one event: payload + full attempt history across receivers)
  // --------------------------------------------------------------------------

  public async getDelivery(eventId: string, tenant?: TenantContext): Promise<DeliveryDetail> {
    // Tenant isolation: the event must have at least one delivery attempt to a
    // receiver the caller owns, otherwise it is "not found" for this tenant. This
    // confines a true tenant AND a platform admin acting inside a workspace host;
    // only an unconfined platform admin (full-platform scope) skips the check.
    if (tenant && !activeTenantScope(tenant).all) {
      const scope = tenantScope(tenant, 'i.tenant_id');
      const ownRows = (await this.db.query<any[]>(
        `SELECT 1 FROM delivery_attempts da JOIN integrations i ON i.id = da.integration_id
         WHERE da.outbox_event_id = ?${scope.clause ? ` AND ${scope.clause}` : ''} LIMIT 1`,
        [eventId, ...scope.params],
      )) as any[];
      if (ownRows.length === 0) {
        throw new NotFoundException(`No delivery record found for event ${eventId}`);
      }
    }

    const outboxRows = (await this.db.query<any[]>(
      'SELECT payload, status FROM outbox_events WHERE event_id = ? LIMIT 1',
      [eventId],
    )) as any[];
    const outbox = outboxRows[0];

    const punchRows = (await this.db.query<any[]>(
      `SELECT a.employee_id, a.vendor, a.punch_type, a.punch_time_utc, d.device_code, m.metadata AS mapping_metadata
       FROM attendance_logs a
       LEFT JOIN devices d ON d.id = a.device_id
       LEFT JOIN device_employee_mappings m
         ON (m.device_id = a.device_id AND m.external_employee_id = a.employee_id)
       WHERE a.event_fingerprint = ? LIMIT 1`,
      [eventId],
    )) as any[];
    const p = punchRows[0];
    let punchMeta: Record<string, unknown> = {};
    if (p?.mapping_metadata) {
      punchMeta =
        typeof p.mapping_metadata === 'string'
          ? JSON.parse(p.mapping_metadata)
          : p.mapping_metadata;
    }

    const attemptRows = (await this.db.query<any[]>(
      `SELECT da.id, da.integration_id, da.attempt_number, da.status, da.trigger_source, da.actor,
              da.http_status_code, da.latency_ms, da.response_excerpt, da.error_message, da.created_at,
              i.name AS receiver_name
       FROM delivery_attempts da
       LEFT JOIN integrations i ON i.id = da.integration_id
       WHERE da.outbox_event_id = ?
       ORDER BY da.id ASC`,
      [eventId],
    )) as any[];

    if (!outbox && attemptRows.length === 0 && !p) {
      throw new NotFoundException(`No delivery record found for event ${eventId}`);
    }

    return {
      eventId,
      outboxStatus: outbox?.status ?? null,
      payload: outbox?.payload
        ? typeof outbox.payload === 'string'
          ? JSON.parse(outbox.payload)
          : outbox.payload
        : null,
      punch: p
        ? {
            employeeId: p.employee_id || null,
            employeeName: (punchMeta['employeeName'] as string) || null,
            department: (punchMeta['department'] as string) || null,
            deviceCode: p.device_code || null,
            vendor: p.vendor || null,
            punchType: p.punch_type || null,
            punchTime: p.punch_time_utc ? new Date(p.punch_time_utc).toISOString() : null,
          }
        : null,
      attempts: attemptRows.map((r) => ({
        id: r.id,
        integrationId: r.integration_id,
        receiverName: r.receiver_name || null,
        attemptNumber: r.attempt_number,
        status: r.status,
        triggerSource: r.trigger_source || 'AUTOMATIC',
        actor: r.actor || null,
        httpStatusCode: r.http_status_code != null ? Number(r.http_status_code) : null,
        latencyMs: r.latency_ms != null ? Number(r.latency_ms) : null,
        responseExcerpt: r.response_excerpt || null,
        errorMessage: r.error_message || null,
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
      })),
    };
  }

  // --------------------------------------------------------------------------
  // Manual re-delivery
  // --------------------------------------------------------------------------

  private async loadIntegration(
    integrationId: number,
    tenant?: TenantContext,
  ): Promise<IntegrationSubscriptionDetails> {
    // Tenant isolation: a tenant can only resend through its own receivers.
    const scope = tenant ? tenantScope(tenant, 'tenant_id') : { clause: '', params: [] };
    const rows = (await this.db.query<any[]>(
      `SELECT id, organization_id, payload_tenant_id, payload_organization_id, name, target_type,
              endpoint_url, auth_type, secret_reference, retry_limit, timeout_ms
       FROM integrations WHERE id = ?${scope.clause ? ` AND ${scope.clause}` : ''} LIMIT 1`,
      [integrationId, ...scope.params],
    )) as any[];
    const r = rows[0];
    if (!r) throw new NotFoundException(`Receiver (integration) ${integrationId} not found`);
    return {
      id: r.id,
      organizationId: String(r.organization_id),
      tenantId: r.payload_tenant_id ?? null,
      payloadOrganizationId: r.payload_organization_id ?? null,
      name: r.name,
      targetType: r.target_type,
      endpointUrl: r.endpoint_url,
      authType: r.auth_type,
      secretReference: r.secret_reference,
      retryLimit: r.retry_limit || 5,
      timeoutMs: r.timeout_ms || 10000,
      filterRules: null,
    };
  }

  /**
   * Tenant isolation for a resend source: the event must already have a delivery
   * attempt to a receiver the caller owns (the same ownership test the list and
   * detail views use). This stops a tenant from resending ANOTHER tenant's punch
   * payload to its own receiver. An unconfined platform admin (full scope) is
   * never restricted.
   */
  private async eventOwnedByTenant(eventId: string, tenant?: TenantContext): Promise<boolean> {
    if (!tenant || activeTenantScope(tenant).all) return true;
    const scope = tenantScope(tenant, 'i.tenant_id');
    const rows = (await this.db.query<any[]>(
      `SELECT 1 FROM delivery_attempts da JOIN integrations i ON i.id = da.integration_id
       WHERE da.outbox_event_id = ?${scope.clause ? ` AND ${scope.clause}` : ''} LIMIT 1`,
      [eventId, ...scope.params],
    )) as any[];
    return rows.length > 0;
  }

  public async redeliver(
    eventIds: string[],
    integrationId: number,
    actor: string,
    tenant?: TenantContext,
  ): Promise<RedeliverResult> {
    const started = Date.now();
    const unique = [...new Set((eventIds || []).map((e) => String(e).trim()).filter(Boolean))];
    if (unique.length === 0) throw new BadRequestException('No event ids supplied');
    if (!integrationId)
      throw new BadRequestException('A target receiver (integrationId) is required');

    // Enforces tenant ownership of the target receiver (404 if not in tenant).
    const integration = await this.loadIntegration(integrationId, tenant);

    const results: RedeliverRowResult[] = [];
    let delivered = 0;
    let failed = 0;

    for (const eventId of unique) {
      try {
        // Isolation: never resend an event the caller's tenant does not own.
        if (!(await this.eventOwnedByTenant(eventId, tenant))) {
          failed++;
          results.push({
            eventId,
            success: false,
            message: 'Event not found for this tenant — cannot resend.',
          });
          continue;
        }
        const evRows = (await this.db.query<any[]>(
          'SELECT payload FROM outbox_events WHERE event_id = ? LIMIT 1',
          [eventId],
        )) as any[];
        const ev = evRows[0];
        if (!ev) {
          failed++;
          results.push({
            eventId,
            success: false,
            message: 'Event not found in the outbox — cannot resend.',
          });
          continue;
        }
        const payload: Record<string, unknown> =
          typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
        // Apply this receiver's payload identifier overrides (same as the auto path).
        if (integration.payloadOrganizationId != null && integration.payloadOrganizationId !== '') {
          payload['organizationId'] = integration.payloadOrganizationId;
        }
        if (integration.tenantId != null && integration.tenantId !== '') {
          payload['tenantId'] = integration.tenantId;
        }

        const nRows = (await this.db.query<any[]>(
          'SELECT COALESCE(MAX(attempt_number), 0) + 1 AS n FROM delivery_attempts WHERE outbox_event_id = ? AND integration_id = ?',
          [eventId, integrationId],
        )) as any[];
        const attemptNumber = Number(nRows[0]?.n ?? 1);

        const r = await this.dispatcher.dispatch(integration, eventId, payload, attemptNumber, {
          triggerSource: 'MANUAL',
          actor,
        });

        if (r.success) {
          delivered++;
          results.push({
            eventId,
            success: true,
            statusCode: r.statusCode ?? null,
            message: `Delivered (HTTP ${r.statusCode})`,
          });
        } else {
          failed++;
          results.push({
            eventId,
            success: false,
            statusCode: r.statusCode ?? null,
            message: r.error || 'Delivery failed',
          });
        }
      } catch (err: unknown) {
        failed++;
        results.push({
          eventId,
          success: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.logger.info(
      { integrationId, actor, total: unique.length, delivered, failed },
      'Manual punch-log redelivery finished',
    );

    return {
      summary: { total: unique.length, delivered, failed },
      durationMs: Date.now() - started,
      results,
    };
  }
}
