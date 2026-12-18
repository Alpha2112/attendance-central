// Raw DB rows are typed as `any` to satisfy DatabaseClient.query's mysql2
// RowDataPacket/ResultSetHeader constraint (mysql2 is not a direct dependency of
// this app), matching the convention used across the API's data-access code
// (see integrations.service.ts). Device/push payloads are loosely shaped too.
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  GoneException,
  ServiceUnavailableException,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  DatabaseClient,
  DeviceRepository,
  AttendanceLogRepository,
  DeviceEmployeeMappingRepository,
  OutboxRepository,
  runInTransaction,
  bindToConnection,
  type DeviceEntity,
  type PoolConnection,
} from '@attendance/database';
import { AppLogger } from '@attendance/logging';
import { LOGGER_TOKEN } from '../logging/logging.module.js';
import { ISAPIClient, type HikvisionAcsEventRecord } from '@attendance/adapter-hikvision';
import { SupremaDeviceAdapter } from '@attendance/adapter-suprema';
import { KafkaProducer } from '@attendance/kafka';
import {
  generateEventFingerprint,
  KAFKA_TOPICS,
  PunchType,
  VerificationType,
  normalizePunchType,
  normalizeVerificationType,
  type RawAttendanceEvent,
  type DeviceModel,
  type SyncCursor,
} from '@attendance/contracts';
import { PunchQueryDto, IngestPunchDto } from './dto/punch-query.dto.js';
import { type TenantContext } from '../auth/auth.types.js';
import {
  tenantScope,
  activeTenantScope,
  ownsTenantRow,
  assertTenantOwnership,
} from '../auth/tenant-scope.js';
import { randomUUID } from 'node:crypto';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { enforceTenantActive } from '../entitlements/feature-enforcement.js';
import { AuditService } from '../audit/audit.service.js';
import { MAX_EXPORT_ROWS, toPunchCsv } from './punch-export.js';
import { openDeviceMetadata } from '../devices/device-credentials.js';
import { hashPushToken, isPushTokenShaped } from '../devices/device-push-token.js';
import {
  readCollectionCadenceConfig,
  pullModeFor,
  shouldPullNow,
  readSupremaCatchupIntervalMs,
  isCatchupDue,
  type CollectionCadenceConfig,
  type PullMode,
} from './collection-cadence.js';
import { assessClock, measureClockOffset, type ClockStatus } from './clock-drift.js';
import { instantFromWallInZone, terminalTimeAtOffset } from './terminal-time.js';
import { readAnvizPollIntervalMs } from './collection-cadence.js';
import { collectionStartMs, isBeforeCollectionStart } from './collection-start.js';
import { ZKTecoAdmsPushHandler } from '@attendance/adapter-zkteco';
import { AnvizDeviceAdapter, AnvizStoreError } from '@attendance/adapter-anviz';
import {
  ADMS_POLL_DELAY_SECONDS,
  admsBodyText,
  admsSeenRecently,
  admsTable,
  buildAdmsAttlogQuery,
  buildAdmsOptionsReply,
  markAdmsSeen,
  normalizeAdmsSerial,
  parseAdmsStamp,
} from './zkteco-adms.js';
import {
  parseTerminalWallTime,
  wallTimeInZone,
  isoInZone,
  isoFromWallAndInstant,
  formatWallTime,
} from '@attendance/contracts';

/**
 * SQL predicate: outbox event `o` is FULLY delivered — published, and every
 * receiver it was attempted to has at least one SUCCESS. Only such history is
 * removed when punches are deleted/purged; anything queued, in flight, failed
 * or partly failed is kept (the outbox row carries its own payload, so it can
 * still be delivered or resent from Punch Log Recovery).
 */
const FULLY_DELIVERED = (o: string): string => `${o}.status = 'PUBLISHED'
  AND NOT EXISTS (
    SELECT 1 FROM delivery_attempts x
     WHERE x.outbox_event_id = ${o}.event_id
       AND NOT EXISTS (
         SELECT 1 FROM delivery_attempts y
          WHERE y.outbox_event_id = x.outbox_event_id
            AND y.integration_id = x.integration_id
            AND y.status = 'SUCCESS'))`;

/**
 * A tenant context confined to the tenant that OWNS a device. Used to scope the
 * "recent events" returned by a device sync, so a sync response can never carry
 * another tenant's punches regardless of who (or what) triggered it.
 */
function deviceOwnerScope(device: DeviceEntity): TenantContext {
  return {
    userId: 0,
    organizationId: device.organization_id,
    tenantId: device.tenant_id ?? null,
    scope: 'TENANT',
    workspaceTenantId: null,
  };
}

/**
 * Source recorded for a dashboard-simulated punch — always, whatever the client
 * sends, so test data can never pass as a real PUSH/PULL/REALTIME device event.
 */
const SIMULATED_SOURCE = 'SIMULATED';

/**
 * Normalizes a pushed Hikvision event to the record shape the pull path ingests.
 * Push JSON uses `dateTime` (top level) and `majorEventType`/`subEventType`;
 * the ISAPI search shape uses `time` and `major`/`minor`. Returns null when
 * there is no event object at all.
 */
function toAcsRecord(raw: any): HikvisionAcsEventRecord | null {
  const ev = raw.AccessControllerEvent ?? raw.AcsEvent ?? raw;
  if (!ev || typeof ev !== 'object') return null;
  const num = (v: unknown): number | undefined => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
  };
  const rawTime = ev.time ?? raw.dateTime ?? ev.dateTime;
  const time = rawTime && !Number.isNaN(Date.parse(String(rawTime))) ? String(rawTime) : '';
  const employee = ev.employeeNoString ?? ev.employeeNo;
  return {
    major: num(ev.major ?? ev.majorEventType) ?? 0,
    minor: num(ev.minor ?? ev.subEventType) ?? 0,
    time,
    employeeNoString: employee != null && employee !== '' ? String(employee) : undefined,
    cardNo: ev.cardNo != null && ev.cardNo !== '' ? String(ev.cardNo) : undefined,
    name: typeof ev.name === 'string' ? ev.name : undefined,
    currentVerifyMode: typeof ev.currentVerifyMode === 'string' ? ev.currentVerifyMode : undefined,
    serialNo: num(ev.serialNo),
    doorNo: num(ev.doorNo),
  };
}

/** Columns + joins shared by the punch list and the CSV export. */
const PUNCH_SELECT = `
  SELECT
    a.id, a.event_date, a.employee_id, a.device_id, a.vendor, a.punch_type,
    a.verification_type, a.punch_time, a.punch_time_utc, a.received_at, a.source,
    a.sync_mode, a.sync_job_id, a.event_fingerprint,
    d.device_code, d.name AS device_name, o.code AS organization_code,
    m.metadata AS mapping_metadata
  FROM attendance_logs a
  LEFT JOIN devices d ON d.id = a.device_id
  LEFT JOIN organizations o ON o.id = a.organization_id
  LEFT JOIN device_employee_mappings m
    ON (m.device_id = a.device_id AND m.external_employee_id = a.employee_id)`;

export interface PurgeCounts {
  attendanceLogs: number;
  rawLogs: number;
  outboxEvents: number;
  deliveryAttempts: number;
}

/** Outbox event type that external webhook subscriptions subscribe to. */
const WEBHOOK_EVENT_TYPE = 'attendance.normalized.v1';

export interface PunchLogItem {
  id: number;
  eventDate: string;
  employeeId: string;
  employeeName: string;
  department: string;
  deviceId: number;
  deviceCode: string;
  deviceName: string;
  organizationCode?: string | null;
  vendor: string;
  punchType: string;
  verificationType: string;
  punchTime: string;
  punchTimeUtc: string;
  receivedAt: string;
  source: string;
  syncMode: string; // 'AUTOMATIC' | 'MANUAL'
  syncJobId?: number | null;
  cardNo?: string;
  fingerprint: string;
}

/** Read model for the device page's "Punch collection" card. */
export interface CollectionStatus {
  deviceId: number;
  serverTime: string;
  push: {
    /** URL = per-terminal push URL (Hikvision); ADMS = ZKTeco Cloud Server; NONE = no push. */
    kind: 'URL' | 'ADMS' | 'NONE';
    urlConfigured: boolean;
    /** false = this terminal type has no automatic collection (e.g. Dahua). */
    collectionSupported: boolean;
    active: boolean;
    lastRequestAt: string | null;
    activeWindowSeconds: number;
  };
  pull: {
    supported: boolean;
    running: boolean;
    mode: PullMode;
    intervalSeconds: number;
    lastRunAt: string | null;
    nextRunAt: string | null;
    /** Result of the last pass (Anviz); null when not tracked / not run yet. */
    ok: boolean | null;
    message: string | null;
  };
  /** Terminal clock vs. when its pushed punches arrived (clock-drift.ts). */
  clock: {
    status: ClockStatus;
    /** + terminal ahead / − behind, seconds; null until a live push is seen. */
    offsetSeconds: number | null;
    measuredAt: string | null;
    /** The UTC offset the terminal reports, e.g. +03:00. */
    terminalUtcOffset: string | null;
    samples: number;
  };
  /**
   * Suprema (G-SDK gateway): the live event stream plus the periodic catch-up
   * that re-reads the terminal log. `supported` is false for other vendors.
   */
  stream: {
    supported: boolean;
    state: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED' | 'PAUSED' | 'NOT_USED';
    connectedSince: string | null;
    lastEventAt: string | null;
  };
  catchup: {
    supported: boolean;
    intervalSeconds: number;
    lastRunAt: string | null;
    nextRunAt: string | null;
    /** null until the first run since the API started. */
    ok: boolean | null;
    /** Punches the last run found missing and stored. */
    recovered: number;
    message: string | null;
  };
  last24h: { push: number; pull: number; stream: number; other: number };
  lastPunch: { source: string; punchTimeUtc: string | null; storedAt: string | null } | null;
}

/** What happened to one Suprema event on its way into the store. */
type SupremaPersistOutcome = 'inserted' | 'duplicate' | 'skipped' | 'failed';

interface SupremaCatchupResult {
  ok: boolean;
  /** The terminal/gateway could not be read (vs. a punch that failed to save). */
  unreachable: boolean;
  inserted: number;
  duplicates: number;
  message: string | null;
}

const SUPREMA_HALTED_STATUSES = new Set(['STOPPED', 'DISABLED', 'MAINTENANCE']);

/** Outcome of one Anviz collection pass (see runAnvizCollection). */
interface AnvizPassState {
  lastRunAt: number;
  ok: boolean;
  /** The terminal could not be read (vs. a punch that failed to save). */
  unreachable: boolean;
  read: number;
  inserted: number;
  duplicates: number;
  message: string | null;
}

/** Vendors with an automatic collection path. */
const COLLECTING_VENDORS = new Set(['HIKVISION', 'SUPREMA', 'ZKTECO', 'ANVIZ']);

@Injectable()
export class PunchesService implements OnModuleInit, OnModuleDestroy {
  private readonly deviceRepo: DeviceRepository;
  private readonly attendanceRepo: AttendanceLogRepository;
  private readonly mappingRepo: DeviceEmployeeMappingRepository;
  private readonly outboxRepo: OutboxRepository;
  private pollIntervalTimer: NodeJS.Timeout | null = null;
  // Per-device high-water serial so steady-state polls read only the tail of the
  // device log. Rebuilt lazily from the DB after a restart (see getSyncFloor).
  private lastSyncedSerialMap = new Map<number, number>();
  // Re-entrancy guard: a catch-up backfill can span many pages/seconds, and the
  // 1s poller must never stack a second sync on top of one already running.
  private readonly syncInProgress = new Set<number>();
  // Collection cadence (see collection-cadence.ts): while a terminal's push URL is
  // in use, the background pull is only a slow backup. Per-process, in memory —
  // after a restart every terminal starts in LIVE pull (the safe default) until
  // its next push request.
  private readonly cadence: CollectionCadenceConfig = readCollectionCadenceConfig();
  private readonly lastPushAt = new Map<number, number>();
  private readonly lastPullAt = new Map<number, number>();
  private pollTickRunning = false;

  // Suprema devices stream punches in real time through the G-SDK gateway; we keep
  // one live subscription per online device and persist events as they arrive.
  private readonly supremaAdapter: SupremaDeviceAdapter;
  private readonly supremaSubscriptions = new Map<number, () => void>();
  private supremaSetupTimer: NodeJS.Timeout | null = null;
  // Next G-SDK log id to fetch per Suprema device, for backlog reconciliation on
  // reconnect. Rebuilt lazily from the DB after a restart (see getSupremaCursor).
  private readonly supremaCursor = new Map<number, number>();
  // Live-stream health + periodic catch-up (production safety net: a silently
  // dead stream can never hide punches for longer than one catch-up interval).
  private readonly supremaCatchupIntervalMs = readSupremaCatchupIntervalMs();
  private readonly supremaStreaming = new Map<number, number>(); // deviceId -> connected since
  private readonly supremaLastEventAt = new Map<number, number>();
  private readonly supremaCatchupRunning = new Set<number>();
  private readonly supremaCatchupState = new Map<
    number,
    { lastRunAt: number; result: SupremaCatchupResult }
  >();
  // The terminal's own UTC offset (seconds), read from it through the gateway.
  private readonly supremaUtcOffset = new Map<number, number>();
  // ZKTeco ADMS: parser, one queued command per terminal (Check now), and when
  // each terminal was last marked ONLINE (so a 10 s poll is not a DB write).
  private readonly admsHandler = new ZKTecoAdmsPushHandler();
  private readonly admsPendingCommand = new Map<number, { id: number; line: string }>();
  private admsCommandSeq = 0;
  private readonly admsOnlineMarkedAt = new Map<number, number>();
  // Anviz (TC_B over TCP): NEW records pulled on a short cycle, marked collected
  // on the terminal only after they were stored (see AnvizDeviceAdapter).
  private readonly anvizAdapter: AnvizDeviceAdapter;
  private readonly anvizPollIntervalMs = readAnvizPollIntervalMs();
  private anvizTimer: NodeJS.Timeout | null = null;
  private anvizSweeping = false;
  private readonly anvizRunning = new Set<number>();
  private readonly anvizState = new Map<number, AnvizPassState>();
  private readonly anvizStatusMarkedAt = new Map<number, number>();

  constructor(
    @Inject(DatabaseClient) private readonly db: DatabaseClient,
    @Inject(LOGGER_TOKEN) private readonly logger: AppLogger,
    @Inject(KafkaProducer) private readonly kafkaProducer: KafkaProducer,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {
    this.deviceRepo = new DeviceRepository(this.db);
    this.attendanceRepo = new AttendanceLogRepository(this.db);
    this.mappingRepo = new DeviceEmployeeMappingRepository(this.db);
    this.outboxRepo = new OutboxRepository(this.db);
    this.supremaAdapter = new SupremaDeviceAdapter(this.logger);
    this.anvizAdapter = new AnvizDeviceAdapter(this.logger);
  }

  /**
   * Transactional outbox enqueue: writes the normalized event into `outbox_events`
   * in the SAME transaction as the attendance insert, so the real-time webhook
   * dispatcher (ADR-009) delivers it to each company's endpoint. Idempotent — a
   * duplicate fingerprint (e.g. re-sync after a purge) is ignored, not an error.
   */
  private async enqueueWebhookOutbox(
    conn: PoolConnection,
    device: DeviceEntity,
    fingerprint: string,
    eventValue: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.outboxRepo.create(
        {
          eventId: fingerprint,
          eventType: WEBHOOK_EVENT_TYPE,
          aggregateType: 'ATTENDANCE',
          aggregateId: device.device_code,
          organizationId: device.organization_id,
          payload: eventValue,
        },
        conn,
      );
    } catch (err: unknown) {
      const errno =
        typeof err === 'object' && err !== null && 'errno' in err
          ? (err as { errno: number }).errno
          : 0;
      if (errno !== 1062) throw err; // 1062 = duplicate event_id → already enqueued
    }
  }

  public onModuleInit() {
    this.startBackgroundPoller();
    this.startSupremaRealtime();
    this.startAnvizCollection();
  }

  public onModuleDestroy() {
    if (this.pollIntervalTimer) {
      clearInterval(this.pollIntervalTimer);
      this.pollIntervalTimer = null;
    }
    if (this.supremaSetupTimer) {
      clearInterval(this.supremaSetupTimer);
      this.supremaSetupTimer = null;
    }
    if (this.anvizTimer) {
      clearInterval(this.anvizTimer);
      this.anvizTimer = null;
    }
    for (const unsubscribe of this.supremaSubscriptions.values()) {
      try {
        unsubscribe();
      } catch {
        // best effort
      }
    }
    this.supremaSubscriptions.clear();
    this.supremaStreaming.clear();
    this.supremaAdapter.close();
  }

  /**
   * Keeps a live G-SDK subscription open for every online Suprema device so that
   * physical punches land in the Live Punch Stream in real time.
   */
  private startSupremaRealtime() {
    const reconcile = () => {
      void this.ensureSupremaSubscriptions();
    };
    reconcile();
    this.supremaSetupTimer = setInterval(reconcile, 15000);
  }

  private async ensureSupremaSubscriptions(): Promise<void> {
    let devices: DeviceEntity[] = [];
    try {
      // Cross-tenant background worker: subscribe to every tenant's Suprema
      // devices (each punch is stamped with the device's tenant on ingest).
      devices = await this.deviceRepo.findAll();
    } catch {
      return;
    }

    // Attempt to stream from every Suprema device that isn't manually stopped —
    // including ones currently OFFLINE, so they auto-recover to ONLINE the moment
    // the terminal is reachable again. (STOPPED/DISABLED/MAINTENANCE are left alone.)
    const onlineSuprema = devices.filter(
      (d) =>
        d.vendor === 'SUPREMA' &&
        !SUPREMA_HALTED_STATUSES.has(String(d.status ?? '').toUpperCase()),
    );
    const onlineIds = new Set(onlineSuprema.map((d) => d.id));

    // Drop subscriptions for devices that are gone or no longer online.
    for (const [deviceId, unsubscribe] of this.supremaSubscriptions.entries()) {
      if (!onlineIds.has(deviceId)) {
        try {
          unsubscribe();
        } catch {
          // best effort
        }
        this.supremaSubscriptions.delete(deviceId);
        this.supremaStreaming.delete(deviceId);
      }
    }

    // Subscribe to any online Suprema device we are not already streaming; for
    // the ones already streaming, run the periodic catch-up when it is due.
    const now = Date.now();
    for (const device of onlineSuprema) {
      if (this.supremaSubscriptions.has(device.id)) {
        if (
          this.supremaStreaming.has(device.id) &&
          isCatchupDue(
            now,
            this.supremaCatchupState.get(device.id)?.lastRunAt,
            this.supremaCatchupIntervalMs,
          )
        ) {
          void this.runSupremaCatchup(device, 'interval');
        }
        continue;
      }
      // Reserve the slot immediately so a slow subscribe does not get duplicated.
      this.supremaSubscriptions.set(device.id, () => {});
      try {
        const deviceModel = this.toDeviceModel(device);
        // Before opening the real-time stream, drain any punches the terminal
        // buffered while it was unreachable (and read its timezone). Strictly
        // best-effort: runSupremaCatchup never throws, so a failure here never
        // stops the subscription from opening.
        await this.runSupremaCatchup(device, 'connect');
        const unsubscribe = await this.supremaAdapter.subscribe(
          deviceModel,
          async (event) => {
            await this.persistSupremaPunch(device, event);
          },
          undefined,
          // Gateway pushes connect/disconnect transitions -> reflect live status.
          (connected) => {
            void this.updateDeviceStatus(device.id, connected);
            if (!connected) {
              // Drop the held subscription so the reconcile loop re-establishes a
              // fresh connection; the terminal then flips back to ONLINE on its own
              // once it's reachable again (direct connections aren't auto-redialed).
              this.scheduleSupremaResubscribe(device.id);
            }
          },
        );
        this.supremaSubscriptions.set(device.id, unsubscribe);
        this.supremaStreaming.set(device.id, Date.now());
        // Subscription established -> the terminal is reachable.
        void this.updateDeviceStatus(device.id, true);
        this.logger.info(
          { deviceId: device.id, deviceCode: device.device_code },
          'Opened Suprema G-SDK real-time subscription for Live Punch Stream',
        );
      } catch (err: unknown) {
        this.supremaSubscriptions.delete(device.id);
        this.supremaStreaming.delete(device.id);
        // Could not open the stream -> the terminal is unreachable (offline).
        void this.updateDeviceStatus(device.id, false);
        this.logger.warn(
          { deviceId: device.id, error: err instanceof Error ? err.message : String(err) },
          'Failed to open Suprema real-time subscription (will retry)',
        );
      }
    }
  }

  /**
   * Tears down a Suprema subscription after a disconnect so the reconcile loop
   * re-subscribes it with a fresh connection. Deferred so we never stop the
   * consumer from inside its own status handler.
   */
  private scheduleSupremaResubscribe(deviceId: number): void {
    this.supremaStreaming.delete(deviceId);
    setTimeout(() => {
      const unsubscribe = this.supremaSubscriptions.get(deviceId);
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          // best effort
        }
        this.supremaSubscriptions.delete(deviceId);
      }
    }, 0);
  }

  /**
   * Persists a device's live connection status (ONLINE/OFFLINE) + last-seen.
   * Driven passively by the real-time subscription — never opens a new
   * connection — and swallows errors so status writes can never break streaming.
   */
  private async updateDeviceStatus(deviceId: number, connected: boolean): Promise<void> {
    try {
      await this.deviceRepo.updateStatus(deviceId, connected ? 'ONLINE' : 'OFFLINE', new Date());
    } catch {
      // best effort — status reporting must not disrupt the punch stream
    }
  }

  private toDeviceModel(device: DeviceEntity): DeviceModel {
    return {
      id: String(device.id),
      organizationId: String(device.organization_id),
      deviceCode: device.device_code,
      serialNumber: device.serial_number || undefined,
      name: device.name,
      vendor: device.vendor,
      connectionMode: (device.connection_mode as 'PUSH' | 'PULL' | 'HYBRID') || 'HYBRID',
      status: (device.status as DeviceModel['status']) || 'ONLINE',
      host: device.host || undefined,
      port: device.port || undefined,
      timezone: device.timezone || 'UTC',
      metadata: openDeviceMetadata(device.metadata as Record<string, unknown> | null),
      createdAt: device.created_at
        ? new Date(device.created_at).toISOString()
        : new Date().toISOString(),
      updatedAt: device.updated_at
        ? new Date(device.updated_at).toISOString()
        : new Date().toISOString(),
    };
  }

  /**
   * Persists a normalized Suprema real-time punch into raw_punch_logs + attendance_logs
   * (idempotent) and republishes it on attendance.normalized.v1.
   */
  private async persistSupremaPunch(
    device: DeviceEntity,
    event: RawAttendanceEvent,
  ): Promise<SupremaPersistOutcome> {
    try {
      const live = event.source === 'REALTIME';
      if (live) this.supremaLastEventAt.set(device.id, Date.now());
      const rawVendorUserId = event.vendorUserId;
      if (!rawVendorUserId || rawVendorUserId === 'UNKNOWN_USER') return 'skipped';

      const deviceTime = new Date(event.deviceTime);
      if (isNaN(deviceTime.getTime())) return 'skipped';
      // Catch-up never imports history from before the terminal was registered
      // (collection-start.ts); that is Manual Sync's job. Live events always count.
      if (!live && isBeforeCollectionStart(device.created_at, deviceTime)) return 'skipped';
      // G-SDK reports a true UTC instant. The wall reading (what the terminal
      // shows) uses the UTC offset read from the terminal itself; the device's
      // configured timezone is only the fallback until that has been read.
      const terminalOffset = this.supremaUtcOffset.get(device.id);
      const terminalTime =
        terminalOffset !== undefined ? terminalTimeAtOffset(deviceTime, terminalOffset) : null;
      const wallTime = terminalTime?.wall ?? wallTimeInZone(deviceTime, device.timezone);

      return await this.storeTerminalPunch(device, {
        vendorUserId: rawVendorUserId,
        instant: deviceTime,
        wall: wallTime,
        iso: terminalTime?.iso ?? isoInZone(deviceTime, device.timezone),
        vendorPunchType: event.vendorPunchType,
        vendorVerificationType: event.vendorVerificationType,
        source: event.source || 'REALTIME',
        vendorEventId: event.vendorEventId || '',
        rawPayload: event.rawPayload ?? {},
        // Only a live stream event arrives fast enough to measure clock error.
        measureClock: live,
        metadata: {
          realtime: live,
          ...(terminalTime ? { terminalUtcOffset: terminalTime.offset } : {}),
        },
        logMessage: 'Live Suprema punch persisted',
      });
    } catch (err: unknown) {
      this.logger.warn(
        { deviceId: device.id, error: err instanceof Error ? err.message : String(err) },
        'Failed to persist Suprema real-time punch',
      );
      return 'failed';
    }
  }

  /**
   * Stores one terminal punch — the single save path shared by the stream /
   * push vendors (Suprema, ZKTeco ADMS). Idempotent by fingerprint: a punch
   * already stored returns 'duplicate' without a second raw row; otherwise raw
   * row, attendance row and outbox webhook are written (attendance + outbox in
   * one transaction). Throws on a storage error so the caller never advances a
   * bookmark past an unsaved punch.
   */
  private async storeTerminalPunch(
    device: DeviceEntity,
    input: {
      vendorUserId: string;
      instant: Date;
      wall: string;
      iso: string;
      vendorPunchType?: string;
      vendorVerificationType?: string;
      source: string;
      vendorEventId: string;
      rawPayload: unknown;
      measureClock: boolean;
      /** A clock offset measured another way (Anviz: the terminal clock read). */
      clockOffsetSeconds?: number | null;
      metadata: Record<string, unknown>;
      logMessage: string;
    },
  ): Promise<'inserted' | 'duplicate'> {
    const vendor = String(device.vendor).toUpperCase();
    const rawVendorUserId = input.vendorUserId;
    const deviceTime = input.instant;
    const wallTime = input.wall;
    const eventDate = deviceTime.toISOString().split('T')[0]!;
    const punchTimeUtc = deviceTime.toISOString();
    const normalizedPunch = normalizePunchType(vendor, input.vendorPunchType);
    const punchType = normalizedPunch === PunchType.UNKNOWN ? PunchType.IN : normalizedPunch;
    const verificationType = normalizeVerificationType(vendor, input.vendorVerificationType);

    const mapping = await this.mappingRepo.findMapping(device.id, rawVendorUserId);
    const externalEmployeeId = mapping
      ? mapping.external_employee_id
      : `EMP-${rawVendorUserId.padStart(4, '0')}`;

    const fingerprint = generateEventFingerprint({
      organizationId: 'ORG-TECHIVE',
      employeeId: externalEmployeeId,
      deviceId: device.device_code,
      punchTimeUtc,
      punchType,
    });

    // Already stored (live stream and catch-up overlap by design): nothing new,
    // and no extra raw row — one punch leaves one raw row. The UNIQUE
    // fingerprint constraint stays the real guarantee for a concurrent race.
    const existing = await this.db.query<any[]>(
      'SELECT 1 FROM attendance_logs WHERE event_fingerprint = ? AND event_date = ? LIMIT 1',
      [fingerprint, eventDate],
    );
    if (Array.isArray(existing) && existing.length > 0) return 'duplicate';

    const rawLogRes = await this.db.query<any>(
      `INSERT INTO raw_punch_logs (
        event_date, tenant_id, organization_id, device_id, vendor, vendor_event_id,
        vendor_user_id, device_time, received_at, raw_payload, payload_hash, normalization_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), ?, ?, 'PROCESSED')`,
      [
        eventDate,
        device.tenant_id,
        device.organization_id,
        device.id,
        device.vendor,
        input.vendorEventId || randomUUID(),
        rawVendorUserId,
        wallTime,
        JSON.stringify(input.rawPayload ?? {}),
        fingerprint,
      ],
    );
    const rawLogId = rawLogRes.insertId || 1;

    const eventValue: Record<string, unknown> = {
      eventId: randomUUID(),
      schemaVersion: 1,
      organizationId: 'ORG-TECHIVE',
      branchId: device.branch_id ?? null,
      employeeId: externalEmployeeId,
      deviceId: device.device_code,
      vendor: device.vendor,
      // The terminal's own clock reading with its offset; punchTimeUtc = instant.
      punchTime: input.iso,
      punchTimeUtc,
      receivedAt: new Date().toISOString(),
      punchType,
      verificationType,
      source: input.source,
      eventFingerprint: fingerprint,
      metadata: input.metadata,
    };

    // Terminal clock check (clock-drift.ts): "terminal instant − receive time".
    const receivedAt = new Date();
    const clockOffsetSeconds =
      input.clockOffsetSeconds !== undefined
        ? input.clockOffsetSeconds
        : input.measureClock
          ? measureClockOffset(deviceTime, receivedAt)
          : null;

    // Persist attendance + enqueue the outbox webhook event atomically.
    const result = await runInTransaction(this.db, async (conn) => {
      const r = await this.attendanceRepo.insertIdempotent(
        {
          eventDate,
          tenantId: device.tenant_id ?? undefined,
          organizationId: device.organization_id,
          employeeId: externalEmployeeId,
          deviceId: device.id,
          vendor: device.vendor,
          rawLogId,
          punchTime: wallTime,
          punchTimeUtc: deviceTime,
          receivedAt,
          clockOffsetSeconds: clockOffsetSeconds ?? undefined,
          punchType,
          verificationType,
          source: input.source,
          vendorEventId: input.vendorEventId,
          eventFingerprint: fingerprint,
        },
        conn,
      );
      if (r.inserted) {
        await this.enqueueWebhookOutbox(conn, device, fingerprint, eventValue);
      }
      return r;
    });

    if (result.inserted) {
      try {
        await this.kafkaProducer.publish({
          topic: KAFKA_TOPICS.ATTENDANCE_NORMALIZED,
          key: device.device_code,
          value: eventValue,
        });
      } catch {
        // Kafka publish is best-effort; the punch is already persisted.
      }
      this.logger.info(
        {
          deviceCode: device.device_code,
          employeeId: externalEmployeeId,
          punchType,
          verificationType,
          punchTimeUtc,
        },
        input.logMessage,
      );
    }
    return result.inserted ? 'inserted' : 'duplicate';
  }

  /**
   * Returns the G-SDK log id to resume backlog reconciliation from for a Suprema
   * device. Prefers the in-memory cursor; after a restart it is rebuilt from the
   * highest log id already stored (Suprema vendor_event_id is "deviceID:logID"),
   * so a restart resumes near the real boundary instead of re-scanning the whole
   * on-board log. Returns an inclusive start — any re-fetched event is de-duped.
   */
  private async getSupremaCursor(deviceId: number): Promise<number> {
    const cached = this.supremaCursor.get(deviceId);
    if (cached !== undefined) return cached;
    let start = 0;
    try {
      const rows = (await this.db.query(
        `SELECT MAX(CAST(SUBSTRING_INDEX(vendor_event_id, ':', -1) AS UNSIGNED)) AS maxId
         FROM raw_punch_logs
         WHERE device_id = ? AND vendor_event_id LIKE '%:%'`,
        [deviceId],
      )) as Array<{ maxId: number | string | null }>;
      const raw = Array.isArray(rows) && rows[0] ? rows[0].maxId : null;
      start = raw != null ? Number(raw) || 0 : 0;
    } catch {
      start = 0;
    }
    start = Math.max(start, await this.savedCheckpoint(deviceId, 'suprema_log_id'));
    this.supremaCursor.set(deviceId, start);
    return start;
  }

  /**
   * Drains punches a Suprema terminal buffered while it was unreachable, by
   * paging the device log forward from the saved cursor until there is no more.
   * Each event is persisted through the same idempotent path as real-time punches
   * (fingerprint UNIQUE + outbox-on-insert), so overlap with the live stream or a
   * previous run creates no duplicate rows and fires no duplicate webhooks.
   *
   * Runs sequentially before the real-time subscription opens (never concurrently
   * on the shared G-SDK connection). Bounded by MAX_BATCHES per connect; any
   * remainder is drained on the next reconnect.
   */
  private async reconcileSupremaBacklog(
    device: DeviceEntity,
    deviceModel: DeviceModel,
  ): Promise<{ inserted: number; duplicates: number; saveFailed: boolean }> {
    const MAX_BATCHES = 500;
    let cursor: SyncCursor = { lastLogIndex: await this.getSupremaCursor(device.id) };
    let batches = 0;
    let recovered = 0;
    let duplicates = 0;

    for (;;) {
      const res = await this.supremaAdapter.fetchLogs(deviceModel, cursor);
      batches++;

      for (const ev of res.events) {
        const outcome = await this.persistSupremaPunch(device, ev);
        if (outcome === 'inserted') recovered++;
        else if (outcome === 'duplicate') duplicates++;
        else if (outcome === 'failed') {
          // Never move the bookmark past a punch that was not saved: park it AT
          // this event (inclusive start) so the next catch-up retries it.
          // Everything before it in this batch is already stored.
          const logId = Number(
            String(ev.vendorEventId ?? '')
              .split(':')
              .pop(),
          );
          if (Number.isFinite(logId) && logId > 0) this.supremaCursor.set(device.id, logId);
          await this.saveSupremaCheckpoint(device.id);
          return { inserted: recovered, duplicates, saveFailed: true };
        }
      }

      const nextIndex = res.nextCursor?.lastLogIndex;
      if (typeof nextIndex === 'number') {
        this.supremaCursor.set(device.id, nextIndex);
      }

      if (!res.hasMore) break;
      if (batches >= MAX_BATCHES) {
        this.logger.warn(
          { deviceId: device.id, batches, recovered },
          'Suprema backlog reconcile hit the batch cap; remainder will drain on the next reconnect',
        );
        break;
      }
      // Guard against a cursor that fails to advance (never loop forever).
      if (typeof nextIndex !== 'number' || nextIndex <= (cursor.lastLogIndex ?? 0)) break;
      cursor = res.nextCursor ?? cursor;
    }

    if (recovered > 0) {
      this.logger.info(
        { deviceId: device.id, deviceCode: device.device_code, recovered, batches },
        'Reconciled Suprema buffered punches',
      );
    }
    await this.saveSupremaCheckpoint(device.id);
    return { inserted: recovered, duplicates, saveFailed: false };
  }

  /**
   * Persists how far the terminal log has been read (never lowered), so a
   * restart resumes there — even when nothing was stored because the scanned
   * entries predate the terminal's registration. Best-effort.
   */
  private async saveSupremaCheckpoint(deviceId: number): Promise<void> {
    const next = this.supremaCursor.get(deviceId);
    if (next === undefined || next <= 1) return;
    try {
      await this.db.query(
        `INSERT INTO device_sync_checkpoints (device_id, suprema_log_id)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE
           suprema_log_id = GREATEST(COALESCE(suprema_log_id, 0), VALUES(suprema_log_id))`,
        [deviceId, next - 1],
      );
    } catch {
      // Checkpoint table missing/unavailable: the cursor still lives in memory.
    }
  }

  /**
   * One Suprema catch-up: refresh the terminal's UTC offset, then re-read its
   * log from the bookmark and store anything missing (idempotent). Never throws
   * and never overlaps itself per device. On the periodic run, a terminal that
   * cannot be read while its stream "looks" up means the stream is dead
   * (half-open connection) — it is torn down so the reconcile loop redials.
   */
  private async runSupremaCatchup(
    device: DeviceEntity,
    trigger: 'connect' | 'interval' | 'manual',
  ): Promise<SupremaCatchupResult | null> {
    if (this.supremaCatchupRunning.has(device.id)) return null;
    this.supremaCatchupRunning.add(device.id);
    const startedAt = Date.now();
    let result: SupremaCatchupResult;
    try {
      const model = this.toDeviceModel(device);
      try {
        const offset = await this.supremaAdapter.getTerminalUtcOffsetSeconds(model);
        if (offset !== null) this.supremaUtcOffset.set(device.id, offset);
      } catch {
        // Unreadable zone: keep the last known value; fetchLogs below reports reachability.
      }
      const r = await this.reconcileSupremaBacklog(device, model);
      result = {
        ok: !r.saveFailed,
        unreachable: false,
        inserted: r.inserted,
        duplicates: r.duplicates,
        message: r.saveFailed
          ? 'A punch could not be saved; it will be retried on the next catch-up.'
          : null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        { deviceId: device.id, trigger, error: err instanceof Error ? err.message : String(err) },
        'Suprema catch-up could not read the terminal',
      );
      result = {
        ok: false,
        unreachable: true,
        inserted: 0,
        duplicates: 0,
        message: 'The terminal could not be read through the Suprema gateway.',
      };
      if (trigger === 'interval' && this.supremaStreaming.has(device.id)) {
        this.scheduleSupremaResubscribe(device.id);
      }
    } finally {
      this.supremaCatchupRunning.delete(device.id);
    }
    this.supremaCatchupState.set(device.id, { lastRunAt: startedAt, result });
    return result;
  }

  /** "Check now" for a Suprema terminal: one catch-up on demand. */
  private async syncSupremaNow(device: DeviceEntity): Promise<{
    success: boolean;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string;
    events: PunchLogItem[];
  }> {
    if (SUPREMA_HALTED_STATUSES.has(String(device.status ?? '').toUpperCase())) {
      throw new BadRequestException(
        `Terminal ${device.device_code} is ${String(device.status).toLowerCase()} — start it before checking for punches.`,
      );
    }
    const r = await this.runSupremaCatchup(device, 'manual');
    if (r && !r.ok) {
      throw new ServiceUnavailableException(
        r.unreachable
          ? `Terminal ${device.device_code} could not be reached through the Suprema gateway. Check that the gateway is running and the terminal is online.`
          : (r.message ?? 'The check did not finish.'),
      );
    }
    // r === null: a catch-up is already running for this terminal — report nothing new.
    return {
      success: true,
      syncedCount: r ? r.inserted + r.duplicates : 0,
      newCount: r?.inserted ?? 0,
      duplicateCount: r?.duplicates ?? 0,
      deviceCode: device.device_code,
      events: await this.getLiveFeed(10, deviceOwnerScope(device)),
    };
  }

  private startBackgroundPoller() {
    // Automatically poll real devices every 1 second so punches show up on the live stream immediately!
    this.pollIntervalTimer = setInterval(() => void this.runPollTick(), 1000);
  }

  /**
   * One background-poll tick. Cross-tenant: every online Hikvision terminal (all
   * tenants); each ingested punch is stamped with the device's own tenant. A
   * terminal whose push URL is active is pulled only on the backup cadence; any
   * other terminal is pulled every tick (LIVE). Ticks never overlap, and one
   * failing terminal never stops the others.
   */
  private async runPollTick(): Promise<void> {
    if (this.pollTickRunning) return;
    this.pollTickRunning = true;
    try {
      const devices = await this.deviceRepo.findAll();
      const onlineHik = devices.filter((d) => d.vendor === 'HIKVISION' && d.status === 'ONLINE');
      for (const d of onlineHik) {
        const now = Date.now();
        if (
          !shouldPullNow(now, this.lastPushAt.get(d.id), this.lastPullAt.get(d.id), this.cadence)
        ) {
          continue;
        }
        // Stamped on attempt, not success: an unreachable terminal in BACKUP mode
        // is retried on the backup cadence, never hammered every second.
        this.lastPullAt.set(d.id, now);
        try {
          await this.syncFromDevice(d.id);
        } catch {
          // per-device failure: keep polling the rest
        }
      }
    } catch {
      // background poll is best-effort and non-blocking
    } finally {
      this.pollTickRunning = false;
    }
  }

  public async getHistoricalLogs(
    query: PunchQueryDto,
    tenant?: TenantContext,
  ): Promise<{
    items: PunchLogItem[];
    total: number;
    nextCursor?: { punchTimeUtc: string; id: number };
  }> {
    const { conditions, params } = this.punchFilter(query, tenant);

    // Snapshot the filter clause (without the keyset cursor) so we can return an
    // accurate total count of all matching rows, not just the current page.
    const filterConditions = [...conditions];
    const filterParams = [...params];

    if (query.cursorTime && query.cursorId) {
      conditions.push('(a.punch_time_utc < ? OR (a.punch_time_utc = ? AND a.id < ?))');
      params.push(query.cursorTime, query.cursorTime, query.cursorId);
    }

    const limit = Math.min(query.limit || 50, 100);

    const sql = `${PUNCH_SELECT} WHERE ${conditions.join(' AND ')}
      ORDER BY a.punch_time_utc DESC, a.id DESC
      LIMIT ?`;

    params.push(limit + 1);

    const rows = await this.db.query<any[]>(sql, params);
    const hasMore = rows.length > limit;
    const records = hasMore ? rows.slice(0, limit) : rows;

    const items: PunchLogItem[] = records.map((r) => this.toPunchItem(r));

    let nextCursor: { punchTimeUtc: string; id: number } | undefined = undefined;
    if (hasMore && items.length > 0) {
      const last = items[items.length - 1]!;
      nextCursor = {
        punchTimeUtc: last.punchTimeUtc,
        id: last.id,
      };
    }

    // Accurate total of all rows matching the filters (ignores the keyset cursor).
    let total = items.length;
    try {
      const countRows = await this.db.query<any[]>(
        `SELECT COUNT(*) AS n
         FROM attendance_logs a
         LEFT JOIN devices d ON d.id = a.device_id
         LEFT JOIN device_employee_mappings m ON (m.device_id = a.device_id AND m.external_employee_id = a.employee_id)
         WHERE ${filterConditions.join(' AND ')}`,
        filterParams,
      );
      total = Number(countRows[0]?.['n'] ?? items.length);
    } catch {
      /* fall back to page length */
    }

    return {
      items,
      total,
      nextCursor,
    };
  }

  /** WHERE conditions shared by the list, its count and the CSV export. */
  private punchFilter(
    query: PunchQueryDto,
    tenant?: TenantContext,
  ): { conditions: string[]; params: unknown[] } {
    const conditions: string[] = ['1=1'];
    const params: unknown[] = [];

    // Tenant isolation on attendance_logs.tenant_id (backfilled by migration
    // 014). Applied before the count snapshot so totals are tenant-accurate.
    if (tenant) {
      const scope = tenantScope(tenant, 'a.tenant_id');
      if (scope.clause) {
        conditions.push(scope.clause);
        params.push(...scope.params);
      }
    }
    if (query.employeeId) {
      conditions.push('a.employee_id = ?');
      params.push(query.employeeId);
    }
    if (query.deviceId) {
      conditions.push('a.device_id = ?');
      params.push(query.deviceId);
    }
    if (query.deviceCode) {
      conditions.push('d.device_code = ?');
      params.push(query.deviceCode);
    }
    if (query.date) {
      conditions.push('a.event_date = ?');
      params.push(query.date);
    }
    // The page's vendor / punch-type / sync-mode chips filter on the server too,
    // so totals, paging and the CSV export all match what is on screen.
    if (query.vendor) {
      conditions.push('UPPER(a.vendor) = ?');
      params.push(query.vendor.toUpperCase());
    }
    if (query.punchType) {
      conditions.push('a.punch_type = ?');
      params.push(query.punchType);
    }
    if (query.syncMode) {
      conditions.push("COALESCE(a.sync_mode, 'AUTOMATIC') = ?");
      params.push(query.syncMode);
    }
    if (query.search) {
      const s = `%${query.search.trim()}%`;
      conditions.push(
        '(a.employee_id LIKE ? OR a.event_fingerprint LIKE ? OR d.device_code LIKE ? OR m.external_employee_id LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(m.metadata, "$.employeeName")) LIKE ?)',
      );
      params.push(s, s, s, s, s);
    }
    return { conditions, params };
  }

  private toPunchItem(r: any): PunchLogItem {
    let meta: Record<string, unknown> = {};
    if (r.mapping_metadata) {
      meta =
        typeof r.mapping_metadata === 'string'
          ? JSON.parse(r.mapping_metadata)
          : r.mapping_metadata;
    }
    const eventDate = r.event_date
      ? new Date(r.event_date).toISOString().split('T')[0]!
      : new Date().toISOString().split('T')[0]!;
    return {
      id: r.id,
      eventDate,
      employeeId: r.employee_id,
      employeeName: (meta['employeeName'] as string) || `Employee ${r.employee_id}`,
      department: (meta['department'] as string) || 'General Operations',
      deviceId: r.device_id,
      deviceCode: r.device_code || `DEV-${r.device_id}`,
      deviceName: r.device_name || 'Biometric Terminal',
      organizationCode: r.organization_code ?? null,
      vendor: (r.vendor || 'HIKVISION').toUpperCase(),
      punchType: r.punch_type || 'IN',
      verificationType: r.verification_type || 'FACE',
      // Terminal clock reading, shown exactly (no server-timezone conversion).
      punchTime: formatWallTime(r.punch_time),
      punchTimeUtc: r.punch_time_utc ? new Date(r.punch_time_utc).toISOString() : '',
      receivedAt: r.received_at ? new Date(r.received_at).toISOString() : '',
      source: r.source || 'PUSH',
      syncMode: r.sync_mode || 'AUTOMATIC',
      syncJobId: r.sync_job_id ?? null,
      cardNo: (meta['cardNo'] as string) || undefined,
      fingerprint: r.event_fingerprint || '',
    };
  }

  /**
   * Server-side CSV export of every punch matching the list filters (not just
   * the loaded page), tenant-scoped like the list. Capped at MAX_EXPORT_ROWS
   * newest rows; `truncated` says more matched. Plan gating (`export` feature,
   * expiry) is enforced by the route's FeatureGuard.
   */
  public async exportCsv(
    query: PunchQueryDto,
    tenant?: TenantContext,
  ): Promise<{ csv: string; rows: number; truncated: boolean }> {
    const { conditions, params } = this.punchFilter(query, tenant);
    const rows = await this.db.query<any[]>(
      `${PUNCH_SELECT} WHERE ${conditions.join(' AND ')}
        ORDER BY a.punch_time_utc DESC, a.id DESC
        LIMIT ?`,
      [...params, MAX_EXPORT_ROWS + 1],
    );
    const truncated = rows.length > MAX_EXPORT_ROWS;
    const items = (truncated ? rows.slice(0, MAX_EXPORT_ROWS) : rows).map((r) =>
      this.toPunchItem(r),
    );
    return { csv: toPunchCsv(items), rows: items.length, truncated };
  }

  public async getLiveFeed(limit = 25, tenant?: TenantContext): Promise<PunchLogItem[]> {
    const res = await this.getHistoricalLogs({ limit }, tenant);
    return res.items;
  }

  /**
   * Pull a single terminal. `tenant` is the caller's context when invoked over
   * HTTP: the device must belong to the caller's (active) tenant, otherwise 404
   * (never confirm a foreign device exists). Internal callers (the cross-tenant
   * background poller) omit it.
   */
  public async syncFromDevice(
    deviceIdOrCode: string | number,
    tenant?: TenantContext,
  ): Promise<{
    success: boolean;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string;
    events: PunchLogItem[];
    message?: string;
  }> {
    let device: DeviceEntity | null = null;
    if (typeof deviceIdOrCode === 'number') {
      device = await this.deviceRepo.findById(deviceIdOrCode);
    } else {
      const parsedId = parseInt(deviceIdOrCode, 10);
      if (!isNaN(parsedId)) {
        device = await this.deviceRepo.findById(parsedId);
      }
      if (!device) {
        // Device codes are unique per organization: resolve within the caller's
        // organization (legacy default org 1 for internal callers).
        device = await this.deviceRepo.findByOrgAndCode(
          tenant?.organizationId ?? 1,
          deviceIdOrCode,
        );
      }
    }

    if (!device) {
      throw new NotFoundException(`Device ${deviceIdOrCode} not found in registry`);
    }
    // Tenant isolation: a foreign tenant's device is indistinguishable from a
    // missing one (404, same message).
    if (tenant) {
      assertTenantOwnership(
        tenant,
        device.tenant_id,
        `Device ${deviceIdOrCode} not found in registry`,
      );
    }

    // Suprema terminals are read through the G-SDK gateway, never ISAPI.
    if (String(device.vendor).toUpperCase() === 'SUPREMA') {
      return this.syncSupremaNow(device);
    }
    // Anviz: one collection pass now (TC_B over TCP — never the Hikvision ISAPI pull).
    if (String(device.vendor).toUpperCase() === 'ANVIZ') {
      return this.checkAnvizNow(device);
    }
    // ZKTeco terminals push (ADMS); Check now asks the terminal to re-send.
    if (String(device.vendor).toUpperCase() === 'ZKTECO') {
      return this.queueAdmsResend(device);
    }

    // Never run two syncs for the same device at once — a reconnect backfill can
    // take many seconds and the 1s poller would otherwise stack calls on top of it.
    if (this.syncInProgress.has(device.id)) {
      return {
        success: true,
        syncedCount: 0,
        newCount: 0,
        duplicateCount: 0,
        deviceCode: device.device_code,
        events: await this.getLiveFeed(10, deviceOwnerScope(device)),
      };
    }
    this.syncInProgress.add(device.id);
    try {
      return await this.runDeviceSync(device);
    } finally {
      this.syncInProgress.delete(device.id);
    }
  }

  /**
   * Syncs every registered pull-based (Hikvision/ISAPI) terminal, resolving them
   * from the registry instead of a hard-coded device code. Suprema terminals are
   * push + reconcile-on-connect, so they are not pulled here. Returns an aggregate
   * summary plus a per-device breakdown; a failure on one device does not abort
   * the others.
   */
  public async syncAllPullDevices(tenant?: TenantContext): Promise<{
    success: boolean;
    deviceCount: number;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string | null;
    message: string;
    results: Array<{
      deviceCode: string;
      success: boolean;
      newCount: number;
      duplicateCount: number;
      error?: string;
    }>;
  }> {
    const devices = await this.deviceRepo.findAll();
    // Tenant isolation: an HTTP caller only ever syncs (and sees results for)
    // its own active tenant's terminals. No tenant = internal/unconfined caller.
    const pullDevices = devices.filter(
      (d) => d.vendor === 'HIKVISION' && (!tenant || ownsTenantRow(tenant, d.tenant_id)),
    );

    if (pullDevices.length === 0) {
      return {
        success: true,
        deviceCount: 0,
        syncedCount: 0,
        newCount: 0,
        duplicateCount: 0,
        deviceCode: null,
        message:
          'No pull-based (Hikvision) terminal is registered. Suprema terminals stream in real time and reconcile automatically on reconnect.',
        results: [],
      };
    }

    let newCount = 0;
    let duplicateCount = 0;
    let syncedCount = 0;
    const results: Array<{
      deviceCode: string;
      success: boolean;
      newCount: number;
      duplicateCount: number;
      error?: string;
    }> = [];

    for (const d of pullDevices) {
      try {
        const r = await this.syncFromDevice(d.id, tenant);
        newCount += r.newCount;
        duplicateCount += r.duplicateCount;
        syncedCount += r.syncedCount;
        results.push({
          deviceCode: r.deviceCode,
          success: true,
          newCount: r.newCount,
          duplicateCount: r.duplicateCount,
        });
      } catch (err: unknown) {
        results.push({
          deviceCode: d.device_code,
          success: false,
          newCount: 0,
          duplicateCount: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const okCount = results.filter((r) => r.success).length;
    const allOk = okCount === results.length;
    const message = allOk
      ? `Synced ${okCount} terminal(s): ${newCount} new, ${duplicateCount} duplicate(s) rejected.`
      : `Synced ${okCount}/${results.length} terminal(s); ${results.length - okCount} unreachable.`;

    return {
      success: allOk,
      deviceCount: pullDevices.length,
      syncedCount,
      newCount,
      duplicateCount,
      deviceCode: pullDevices.length === 1 ? pullDevices[0]!.device_code : null,
      message,
      results,
    };
  }

  /**
   * Pulls punches from a Hikvision terminal and ingests them idempotently.
   *
   * Catch-up aware: instead of reading only the newest page, it pages BACKWARD
   * from the latest event through the device's on-board buffer until it reaches
   * events that are already stored (or at/below the per-device watermark), so a
   * terminal that was offline for hours, days or weeks backfills every buffered
   * punch the moment it reconnects — bounded only by the device's own log
   * capacity. De-duplication is guaranteed by the `event_fingerprint` UNIQUE
   * constraint (insertIdempotent), so overlapping reads create no duplicate rows
   * and fire no duplicate webhooks.
   */
  private async runDeviceSync(device: DeviceEntity): Promise<{
    success: boolean;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string;
    events: PunchLogItem[];
  }> {
    // Fail closed: only the terminal's own stored connection details are used —
    // never a built-in host or password.
    // Decrypted in memory only (stored encrypted, see device-credentials.ts).
    const meta = openDeviceMetadata(device.metadata as Record<string, unknown> | null);
    const host = device.host;
    const password = meta['password'] as string | undefined;
    if (!host || !password) {
      this.logger.warn(
        { deviceId: device.id, deviceCode: device.device_code, hasHost: !!host },
        'Terminal sync skipped: connection credentials missing',
      );
      throw new BadRequestException(
        `Terminal ${device.device_code} has no stored connection details — add its host and password in the terminal settings.`,
      );
    }
    let port = device.port || 80;
    if (port === 8000) port = 80; // Map SADP 8000 to ISAPI 80
    const username = (meta['username'] as string) || 'admin';

    const client = new ISAPIClient(
      {
        host,
        port,
        username,
        password,
        useHttps: false,
        timeoutMs: 8000,
      },
      this.logger,
    );

    const PAGE_SIZE = 30;
    // Safety bound on a single reconnect's catch-up (~30k buffered punches). The
    // page boundary normally stops us long before this; the cap only guards
    // against a pathological loop. Remaining events are picked up on later polls.
    const MAX_BACKFILL_PAGES = 1000;

    // How many events the terminal currently holds in its on-board buffer.
    const countCheck = await client.searchAcsEvents({
      searchID: randomUUID(),
      searchResultPosition: 0,
      maxResults: 1,
      major: 0,
    });
    const totalMatches = countCheck.AcsEvent?.totalMatches || 0;

    // Serial watermark: everything at/below this is already ingested (or was
    // intentionally skipped by a purge). Snapshotted once so it can't drift as we
    // ingest within this pass. Rebuilt from the DB after a restart.
    const floor = await this.getSyncFloor(device.id);

    let newCount = 0;
    let duplicateCount = 0;
    let syncedCount = 0;
    let highestSerial = floor;
    let pagesRead = 0;

    // Page BACKWARD from the newest event through the buffer, stopping as soon as
    // we reach events already stored (fingerprint duplicate) or at/below the
    // watermark. In steady state this reads a single page; after a long outage it
    // walks back far enough to recover every buffered punch.
    let position = Math.max(0, totalMatches - PAGE_SIZE);
    for (;;) {
      const acsRes = await client.searchAcsEvents({
        searchID: randomUUID(),
        searchResultPosition: position,
        maxResults: PAGE_SIZE,
        major: 0,
      });
      pagesRead++;

      const rawList = acsRes.AcsEvent?.InfoList || [];
      // Oldest-first so the first processed event in the page is the oldest.
      rawList.sort((a, b) => (a.serialNo || 0) - (b.serialNo || 0));
      const infoList = rawList.filter(
        (i) =>
          i.employeeNoString ||
          i.name ||
          i.cardNo ||
          i.minor === 75 ||
          i.minor === 38 ||
          i.minor === 1,
      );

      let pageMinSerial = Number.POSITIVE_INFINITY;
      let sawAttempted = false;
      let oldestAttemptedWasDuplicate = false;
      let reachedCollectionStart = false;

      for (const info of infoList) {
        if (!info.time) continue;
        if (info.serialNo) pageMinSerial = Math.min(pageMinSerial, info.serialNo);
        // Skip anything already covered by the watermark (already synced / purged past).
        if (floor > 0 && info.serialNo && info.serialNo <= floor) continue;
        // History from before the terminal was registered is Manual Sync's job
        // (collection-start.ts). Paging runs newest -> oldest, so once a page
        // holds such an event everything older does too: stop after this page.
        const eventInstant = new Date(info.time);
        if (
          !isNaN(eventInstant.getTime()) &&
          isBeforeCollectionStart(device.created_at, eventInstant)
        ) {
          reachedCollectionStart = true;
          continue;
        }

        const outcome = await this.ingestHikvisionEvent(device, info);
        if (!outcome.processed) continue; // no employee identity -> not a punch

        syncedCount++;
        if (!sawAttempted) {
          oldestAttemptedWasDuplicate = !outcome.inserted;
          sawAttempted = true;
        }
        if (outcome.inserted) newCount++;
        else duplicateCount++;
        if (info.serialNo && info.serialNo > highestSerial) highestSerial = info.serialNo;
      }

      // --- Stop conditions ---
      if (position === 0) break; // reached the oldest event still in the buffer
      if (reachedCollectionStart) break; // older events predate the terminal's registration
      if (pagesRead >= MAX_BACKFILL_PAGES) {
        this.logger.warn(
          { deviceId: device.id, pagesRead },
          'Hikvision backfill hit the page cap; remaining events will sync on the next poll',
        );
        break;
      }
      // Crossed below the watermark -> everything older is already handled.
      if (floor > 0 && pageMinSerial !== Number.POSITIVE_INFINITY && pageMinSerial <= floor) break;
      // Reached already-stored events (oldest punch in this page was a duplicate).
      if (sawAttempted && oldestAttemptedWasDuplicate) break;

      position = Math.max(0, position - PAGE_SIZE);
    }

    // Advance the in-memory watermark so steady-state polls read only the tail.
    if (highestSerial > (this.lastSyncedSerialMap.get(device.id) || 0)) {
      this.lastSyncedSerialMap.set(device.id, highestSerial);
    }

    // Update device status
    await this.deviceRepo.update(device.id, {
      status: 'ONLINE',
    });

    // Recent events are confined to the device's own tenant — a sync response
    // must never carry another tenant's punches.
    const recentFeed = await this.getLiveFeed(10, deviceOwnerScope(device));

    return {
      success: true,
      syncedCount,
      newCount,
      duplicateCount,
      deviceCode: device.device_code,
      events: recentFeed,
    };
  }

  /**
   * Returns the per-device serial watermark used to bound catch-up. Prefers the
   * in-memory value; after a process restart (empty map) it is rebuilt from the
   * highest serial already persisted for the device, so a restart resumes at the
   * real boundary instead of re-scanning the whole on-board buffer.
   */
  /**
   * Saves each of the tenant's terminals' high-water marks (Hikvision serial,
   * Suprema log id) into device_sync_checkpoints — never lowering an existing
   * one. Runs inside the purge transaction, before raw_punch_logs is cleared.
   */
  private async recordSyncCheckpoints(tx: DatabaseClient, tenantId: number): Promise<void> {
    const marks = await tx.query<any[]>(
      `SELECT device_id,
              MAX(CASE WHEN vendor_event_id REGEXP '^[0-9]+$'
                       THEN CAST(vendor_event_id AS UNSIGNED) END) AS hik_serial,
              MAX(CASE WHEN vendor_event_id REGEXP '^[^:]+:[0-9]+$'
                       THEN CAST(SUBSTRING_INDEX(vendor_event_id, ':', -1) AS UNSIGNED) END) AS suprema_log_id
         FROM raw_punch_logs
        WHERE tenant_id = ? AND device_id IS NOT NULL
        GROUP BY device_id`,
      [tenantId],
    );
    for (const m of marks) {
      const hik = m.hik_serial != null ? Number(m.hik_serial) : null;
      const sup = m.suprema_log_id != null ? Number(m.suprema_log_id) : null;
      if (hik == null && sup == null) continue;
      await tx.query(
        `INSERT INTO device_sync_checkpoints (device_id, hik_serial, suprema_log_id)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           hik_serial = GREATEST(COALESCE(hik_serial, 0), COALESCE(VALUES(hik_serial), 0)),
           suprema_log_id = GREATEST(COALESCE(suprema_log_id, 0), COALESCE(VALUES(suprema_log_id), 0))`,
        [m.device_id, hik, sup],
      );
    }
  }

  /** A terminal's saved checkpoint (0 when none, or before migration 034). */
  private async savedCheckpoint(
    deviceId: number,
    column: 'hik_serial' | 'suprema_log_id',
  ): Promise<number> {
    try {
      const rows = (await this.db.query(
        `SELECT ${column} AS v FROM device_sync_checkpoints WHERE device_id = ? LIMIT 1`,
        [deviceId],
      )) as Array<{ v: number | string | null }>;
      const v = Array.isArray(rows) && rows[0] ? rows[0].v : null;
      return v != null ? Number(v) || 0 : 0;
    } catch {
      return 0;
    }
  }

  private async getSyncFloor(deviceId: number): Promise<number> {
    const cached = this.lastSyncedSerialMap.get(deviceId);
    if (cached !== undefined) return cached;
    let floor = 0;
    try {
      const rows = (await this.db.query(
        `SELECT MAX(CAST(vendor_event_id AS UNSIGNED)) AS maxSerial
         FROM raw_punch_logs WHERE device_id = ?`,
        [deviceId],
      )) as Array<{ maxSerial: number | string | null }>;
      const raw = Array.isArray(rows) && rows[0] ? rows[0].maxSerial : null;
      floor = raw != null ? Number(raw) || 0 : 0;
    } catch {
      floor = 0;
    }
    // Never resume below a checkpoint saved before a purge.
    floor = Math.max(floor, await this.savedCheckpoint(deviceId, 'hik_serial'));
    this.lastSyncedSerialMap.set(deviceId, floor);
    return floor;
  }

  /**
   * Normalizes and idempotently persists a single Hikvision ACS event.
   * De-duplication is enforced by the `event_fingerprint` UNIQUE constraint, and
   * the webhook outbox row is enqueued in the SAME transaction only when the
   * attendance row is actually inserted — so replaying an already-seen event is a
   * no-op (no duplicate row, no duplicate webhook).
   *
   * Returns `processed=false` for non-punch records (door relay, system events
   * with no employee identity); otherwise `inserted` reflects whether this was a
   * brand-new punch (true) or an already-stored duplicate (false).
   */
  private async ingestHikvisionEvent(
    device: DeviceEntity,
    info: HikvisionAcsEventRecord,
    source: 'PULL' | 'PUSH' = 'PULL',
  ): Promise<{ processed: boolean; inserted: boolean }> {
    // Extract raw vendor employee ID from event identity attributes.
    // Employee number first, then the card number — never guessed from a display name.
    const rawVendorUserId = info.employeeNoString || info.cardNo;
    // No employee identity (e.g. door relay unlock or invalid system event) -> not a punch.
    if (!rawVendorUserId || !info.time) return { processed: false, inserted: false };

    const deviceTime = new Date(info.time);
    const eventDate = deviceTime.toISOString().split('T')[0]!;
    const punchTimeUtc = deviceTime.toISOString();
    // The exact clock reading shown on the terminal (see terminal-time.ts). Kept
    // as-is for punch_time / device_time and sent to HR as punchTime; the UTC
    // instant (fingerprint, event_date, punch_time_utc) is unchanged.
    const terminalTime = parseTerminalWallTime(info.time);

    // Resolve employee mapping on this device.
    const mapping = await this.mappingRepo.findMapping(device.id, rawVendorUserId);
    const externalEmployeeId = mapping
      ? mapping.external_employee_id
      : `EMP-${rawVendorUserId.padStart(4, '0')}`;

    // Map verification mode accurately by ISAPI minor code first, then payload attributes.
    let verificationType: VerificationType = VerificationType.FACE;
    const verifyModeStr = (info.currentVerifyMode || '').toLowerCase();

    if (
      info.minor === 38 ||
      info.minor === 39 ||
      verifyModeStr === 'fingerprint' ||
      verifyModeStr === 'fp'
    ) {
      verificationType = VerificationType.FINGERPRINT;
    } else if (
      info.minor === 1 ||
      info.minor === 2 ||
      info.minor === 5 ||
      verifyModeStr === 'card'
    ) {
      verificationType = VerificationType.CARD;
    } else if (
      info.minor === 75 ||
      info.minor === 76 ||
      Boolean((info as any).FaceRect) ||
      verifyModeStr === 'face'
    ) {
      verificationType = VerificationType.FACE;
    } else if (verifyModeStr.includes('finger') || verifyModeStr.includes('fp')) {
      verificationType = VerificationType.FINGERPRINT;
    } else if (verifyModeStr.includes('card') || info.cardNo) {
      verificationType = VerificationType.CARD;
    }

    // Map punch type.
    let punchType: PunchType = PunchType.IN;
    if (info.minor === 75 || info.minor === 38 || info.minor === 21 || info.minor === 1) {
      punchType = PunchType.IN;
    } else if (info.minor === 76 || info.minor === 39 || info.minor === 22) {
      punchType = PunchType.OUT;
    }

    const fingerprint = generateEventFingerprint({
      organizationId: 'ORG-TECHIVE',
      employeeId: externalEmployeeId,
      deviceId: device.device_code,
      punchTimeUtc,
      punchType,
    });

    // Already stored (e.g. push got it first and pull is now reading the same
    // event, or the terminal re-sent it): nothing new — skip the raw row too, so
    // one punch leaves one raw row. The UNIQUE fingerprint constraint below stays
    // the real guarantee for a concurrent race; this only keeps the raw log clean.
    const existing = await this.db.query<any[]>(
      'SELECT 1 FROM attendance_logs WHERE event_fingerprint = ? AND event_date = ? LIMIT 1',
      [fingerprint, eventDate],
    );
    if (Array.isArray(existing) && existing.length > 0) {
      return { processed: true, inserted: false };
    }

    // Insert raw punch log.
    const rawLogRes = await this.db.query<any>(
      `INSERT INTO raw_punch_logs (
        event_date, tenant_id, organization_id, device_id, vendor, vendor_event_id,
        vendor_user_id, device_time, received_at, raw_payload, payload_hash, normalization_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), ?, ?, 'PROCESSED')`,
      [
        eventDate,
        device.tenant_id,
        device.organization_id,
        device.id,
        device.vendor,
        String(info.serialNo || randomUUID()),
        rawVendorUserId,
        terminalTime?.wall ?? wallTimeInZone(deviceTime, device.timezone),
        JSON.stringify(info),
        fingerprint,
      ],
    );

    const rawLogId = rawLogRes.insertId || 1;

    const eventValue: Record<string, unknown> = {
      eventId: randomUUID(),
      schemaVersion: 1,
      organizationId: 'ORG-TECHIVE',
      branchId: device.branch_id ?? null,
      employeeId: externalEmployeeId,
      deviceId: device.device_code,
      vendor: device.vendor,
      // The terminal's own clock reading with its offset (exact terminal time);
      // punchTimeUtc carries the instant.
      punchTime: terminalTime?.iso ?? isoInZone(deviceTime, device.timezone),
      punchTimeUtc,
      receivedAt: new Date().toISOString(),
      punchType,
      verificationType,
      source,
      eventFingerprint: fingerprint,
      metadata: {
        hardwareSerial: device.serial_number,
        ...(terminalTime ? { terminalUtcOffset: terminalTime.offset } : {}),
        doorNo: info.doorNo,
        cardNo: info.cardNo,
        userName: info.name,
      },
    };

    // Terminal clock check (clock-drift.ts): only a live push arrives fast enough
    // for "terminal time − receive time" to measure the terminal's clock error.
    const receivedAt = new Date();
    const clockOffsetSeconds =
      source === 'PUSH' ? measureClockOffset(deviceTime, receivedAt) : null;

    // Idempotently insert into attendance_logs + enqueue the outbox event atomically.
    const result = await runInTransaction(this.db, async (conn) => {
      const r = await this.attendanceRepo.insertIdempotent(
        {
          eventDate,
          tenantId: device.tenant_id ?? undefined,
          organizationId: device.organization_id,
          employeeId: externalEmployeeId,
          deviceId: device.id,
          vendor: device.vendor,
          rawLogId,
          punchTime: terminalTime?.wall ?? wallTimeInZone(deviceTime, device.timezone),
          punchTimeUtc: deviceTime,
          receivedAt,
          clockOffsetSeconds: clockOffsetSeconds ?? undefined,
          punchType,
          verificationType,
          source,
          vendorEventId: String(info.serialNo || ''),
          eventFingerprint: fingerprint,
        },
        conn,
      );
      if (r.inserted) {
        await this.enqueueWebhookOutbox(conn, device, fingerprint, eventValue);
      }
      return r;
    });

    if (result.inserted) {
      // Publish to Kafka topic attendance.normalized.v1
      try {
        await this.kafkaProducer.publish({
          topic: KAFKA_TOPICS.ATTENDANCE_NORMALIZED,
          key: device.device_code,
          value: eventValue,
        });
      } catch {
        // Kafka emission fallback
      }
    }

    return { processed: true, inserted: result.inserted };
  }

  public async ingestSimulatedPunch(
    dto: IngestPunchDto,
    tenant?: TenantContext,
  ): Promise<PunchLogItem> {
    // Tenant/workspace isolation: a simulated punch must belong to the caller's
    // workspace, not a hardcoded org. Resolve the organization from the active
    // tenant context (the workspace org); an unconfined platform caller keeps the
    // legacy default of org 1.
    const active = tenant ? activeTenantScope(tenant) : { all: true, tenantId: null };
    const orgId = tenant && !active.all ? tenant.organizationId : 1;
    // An explicitly chosen terminal must exist in this workspace — never silently
    // swap in another one. With no choice, use the workspace's first terminal.
    const requested = dto.deviceCode?.trim();
    let device: DeviceEntity | null;
    if (requested) {
      device = await this.deviceRepo.findByOrgAndCode(orgId, requested);
      if (!device) {
        throw new NotFoundException(`Terminal ${requested} was not found in this workspace`);
      }
    } else {
      device = (await this.deviceRepo.listByOrg(orgId))[0] ?? null;
    }
    if (!device) {
      throw new NotFoundException('No active terminal found for punch simulation');
    }
    // Creating (test) punch data is a write: blocked on an expired subscription
    // (platform admin in the workspace: allowed + audited).
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'punches.simulate',
    });
    // The punch belongs to the device's tenant (falls back to the active tenant).
    const writeTenantId = device.tenant_id ?? active.tenantId ?? null;
    // Use the device's real organization code (not a hardcoded tenant) so the
    // event fingerprint and outbound payload carry the correct org.
    const orgRows = (await this.db.query('SELECT code FROM organizations WHERE id = ? LIMIT 1', [
      device.organization_id,
    ])) as Array<{ code: string }>;
    const orgCode = orgRows[0]?.code ?? String(device.organization_id);

    const externalEmployeeId = dto.employeeId || 'EMP-1001';
    const now = new Date();
    const eventDate = now.toISOString().split('T')[0]!;
    const punchTimeUtc = now.toISOString();
    const wallTime = wallTimeInZone(now, device.timezone);
    const punchType = (dto.punchType as PunchType) || PunchType.IN;
    const verificationType = (dto.verificationType as VerificationType) || VerificationType.FACE;

    const fingerprint = generateEventFingerprint({
      organizationId: orgCode,
      employeeId: externalEmployeeId,
      deviceId: device.device_code,
      punchTimeUtc,
      punchType,
    });

    const rawLogRes = await this.db.query<any>(
      `INSERT INTO raw_punch_logs (
        event_date, tenant_id, organization_id, device_id, vendor, vendor_event_id,
        vendor_user_id, device_time, received_at, raw_payload, payload_hash, normalization_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(6), ?, ?, 'PROCESSED')`,
      [
        eventDate,
        writeTenantId,
        device.organization_id,
        device.id,
        device.vendor,
        randomUUID(),
        dto.vendorUserId || '1001',
        wallTime,
        JSON.stringify({ simulated: true, cardNo: dto.cardNo }),
        fingerprint,
      ],
    );

    const rawLogId = rawLogRes.insertId || 1;

    const attRecord = await this.attendanceRepo.insertIdempotent({
      eventDate,
      tenantId: writeTenantId ?? undefined,
      organizationId: device.organization_id,
      employeeId: externalEmployeeId,
      deviceId: device.id,
      vendor: device.vendor,
      rawLogId,
      punchTime: wallTime,
      punchTimeUtc: now,
      receivedAt: now,
      punchType,
      verificationType,
      source: SIMULATED_SOURCE,
      vendorEventId: randomUUID(),
      eventFingerprint: fingerprint,
    });

    // Publish to Kafka topic attendance.normalized.v1
    try {
      await this.kafkaProducer.publish({
        topic: KAFKA_TOPICS.ATTENDANCE_NORMALIZED,
        key: device.device_code,
        value: {
          eventId: randomUUID(),
          schemaVersion: 1,
          organizationId: orgCode,
          employeeId: externalEmployeeId,
          deviceId: device.device_code,
          vendor: device.vendor,
          punchTime: isoInZone(now, device.timezone),
          punchTimeUtc,
          receivedAt: now.toISOString(),
          punchType,
          verificationType,
          source: SIMULATED_SOURCE,
          eventFingerprint: fingerprint,
          metadata: { cardNo: dto.cardNo },
        },
      });
    } catch {
      // Kafka fallback
    }

    return {
      id: attRecord?.id || rawLogId,
      eventDate,
      employeeId: externalEmployeeId,
      employeeName:
        externalEmployeeId === 'EMP-1001' ? 'Sarah Jenkins' : `Employee ${externalEmployeeId}`,
      department: 'Engineering & Biometrics',
      deviceId: device.id,
      deviceCode: device.device_code,
      deviceName: device.name,
      vendor: device.vendor,
      punchType,
      verificationType,
      punchTime: formatWallTime(wallTime),
      punchTimeUtc,
      receivedAt: now.toISOString(),
      source: SIMULATED_SOURCE,
      syncMode: 'AUTOMATIC',
      cardNo: dto.cardNo,
      fingerprint,
    };
  }

  /**
   * LEGACY shared push URL (no token). It used to file every event under
   * organization 1's demo terminal, whichever tenant's device sent it — so it is
   * now refused (410). Each terminal must push to its own tokenized URL.
   */
  public async handleLegacyHikvisionPush(): Promise<never> {
    this.logger.warn(
      'Hikvision push to the legacy shared URL refused — configure the terminal with its own push URL',
    );
    throw new GoneException(
      'This shared push URL is retired. Configure the terminal with its own push URL (Devices → Push URL).',
    );
  }

  /**
   * Public, token-authenticated Hikvision push receiver. The token identifies
   * exactly one terminal, so the event is stamped with THAT terminal's tenant
   * and organization. Unknown/revoked token → 404 (nothing stored); a stopped
   * terminal's pushes are acknowledged but not ingested.
   */
  /**
   * How a terminal's punches are being collected right now — push health, the
   * pull cadence it implies, and where the last day's punches came from. Read-only;
   * tenant-scoped (a foreign tenant's device is a 404, same as a missing one).
   */
  public async getCollectionStatus(
    deviceId: number,
    tenant?: TenantContext,
  ): Promise<CollectionStatus> {
    const notFound = `Device ${deviceId} not found in registry`;
    const device = await this.deviceRepo.findById(deviceId);
    if (!device) throw new NotFoundException(notFound);
    if (tenant) assertTenantOwnership(tenant, device.tenant_id, notFound);

    const now = Date.now();
    const pushAt = this.lastPushAt.get(device.id);
    const pullAt = this.lastPullAt.get(device.id);
    const vendorUpper = String(device.vendor).toUpperCase();
    const isAnviz = vendorUpper === 'ANVIZ';
    const anvizState = isAnviz ? this.anvizState.get(device.id) : undefined;
    const pullCapable = vendorUpper === 'HIKVISION' || isAnviz;
    const mode: PullMode = pullModeFor(now, pushAt, this.cadence);
    const pushUrlConfigured =
      typeof (device as { push_token_hash?: unknown }).push_token_hash === 'string' &&
      (device as { push_token_hash?: string }).push_token_hash !== '';

    const counts = (await this.db.query<any[]>(
      `SELECT source, COUNT(*) AS n FROM attendance_logs
        WHERE device_id = ? AND created_at >= (UTC_TIMESTAMP(6) - INTERVAL 1 DAY)
        GROUP BY source`,
      [device.id],
    )) as Array<{ source: string; n: number | string }>;
    const last24h = { push: 0, pull: 0, stream: 0, other: 0 };
    for (const r of Array.isArray(counts) ? counts : []) {
      const n = Number(r.n) || 0;
      if (r.source === 'PUSH') last24h.push += n;
      else if (r.source === 'PULL' || r.source === 'RECONCILIATION') last24h.pull += n;
      else if (r.source === 'REALTIME') last24h.stream += n;
      else last24h.other += n;
    }
    const lastRows = (await this.db.query<any[]>(
      // created_at is the DB's own UTC clock — formatted in SQL so the driver's
      // local-time conversion can't shift it. punch_time_utc round-trips through
      // the driver exactly as every other punch read in this service does.
      `SELECT source, punch_time_utc,
              DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS stored_at
         FROM attendance_logs
        WHERE device_id = ? ORDER BY id DESC LIMIT 1`,
      [device.id],
    )) as Array<{ source: string; punch_time_utc: Date | string | null; stored_at: string | null }>;
    const last = Array.isArray(lastRows) && lastRows[0] ? lastRows[0] : null;
    const iso = (v: Date | string | null | undefined): string | null => {
      if (v == null) return null;
      const d = v instanceof Date ? v : new Date(v);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    };
    const intervalSeconds = isAnviz
      ? Math.round(this.anvizPollIntervalMs / 1000)
      : mode === 'BACKUP'
        ? Math.round(this.cadence.backupPullIntervalMs / 1000)
        : 1;

    // Terminal clock: last few live pushes of the past day (clock-drift.ts).
    const clockRows = (await this.db.query<any[]>(
      `SELECT a.clock_offset_seconds AS off,
              DATE_FORMAT(a.created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS at,
              JSON_UNQUOTE(JSON_EXTRACT(r.raw_payload, '$.time')) AS terminal_time
         FROM attendance_logs a
         LEFT JOIN raw_punch_logs r ON r.id = a.raw_log_id
        WHERE a.device_id = ?
          AND a.clock_offset_seconds IS NOT NULL
          AND a.created_at >= (UTC_TIMESTAMP(6) - INTERVAL 1 DAY)
        ORDER BY a.id DESC LIMIT 5`,
      [device.id],
    )) as Array<{ off: number | string; at: string; terminal_time: string | null }>;
    const clockSamples = Array.isArray(clockRows) ? clockRows : [];
    const clock = assessClock(clockSamples.map((c) => Number(c.off)));
    const latestClock = clockSamples[0];

    const isSuprema = String(device.vendor).toUpperCase() === 'SUPREMA';
    const streamingSince = this.supremaStreaming.get(device.id);
    const lastEventAt = this.supremaLastEventAt.get(device.id);
    const catchupState = this.supremaCatchupState.get(device.id);
    const supremaOffset = this.supremaUtcOffset.get(device.id);
    const streamState: CollectionStatus['stream']['state'] = !isSuprema
      ? 'NOT_USED'
      : SUPREMA_HALTED_STATUSES.has(String(device.status ?? '').toUpperCase())
        ? 'PAUSED'
        : streamingSince !== undefined
          ? 'CONNECTED'
          : this.supremaSubscriptions.has(device.id)
            ? 'CONNECTING'
            : 'DISCONNECTED';
    const toIso = (ms: number | undefined) => (ms != null ? new Date(ms).toISOString() : null);

    return {
      deviceId: device.id,
      serverTime: new Date(now).toISOString(),
      push: {
        kind:
          String(device.vendor).toUpperCase() === 'ZKTECO'
            ? 'ADMS'
            : String(device.vendor).toUpperCase() === 'HIKVISION'
              ? 'URL'
              : 'NONE',
        urlConfigured: pushUrlConfigured,
        collectionSupported: COLLECTING_VENDORS.has(vendorUpper),
        active: mode === 'BACKUP',
        lastRequestAt: pushAt != null ? new Date(pushAt).toISOString() : null,
        activeWindowSeconds: Math.round(this.cadence.pushActiveWindowMs / 1000),
      },
      pull: {
        supported: pullCapable,
        // Anviz is pulled whatever its last status (that is how it comes back);
        // only a manual Stop pauses it.
        running: isAnviz
          ? !SUPREMA_HALTED_STATUSES.has(String(device.status ?? '').toUpperCase())
          : pullCapable && device.status === 'ONLINE',
        mode: isAnviz ? 'LIVE' : mode,
        ok: anvizState ? anvizState.ok : null,
        message: anvizState?.message ?? null,
        intervalSeconds,
        lastRunAt: pullAt != null ? new Date(pullAt).toISOString() : null,
        nextRunAt:
          pullCapable && pullAt != null
            ? new Date(pullAt + intervalSeconds * 1000).toISOString()
            : null,
      },
      clock: {
        status: clock.status,
        offsetSeconds: clock.offsetSeconds,
        measuredAt: latestClock ? iso(latestClock.at) : null,
        terminalUtcOffset: latestClock
          ? (parseTerminalWallTime(latestClock.terminal_time)?.offset ??
            (isSuprema && supremaOffset !== undefined
              ? terminalTimeAtOffset(new Date(), supremaOffset).offset
              : null))
          : null,
        samples: clockSamples.length,
      },
      stream: {
        supported: isSuprema,
        state: streamState,
        connectedSince: toIso(streamingSince),
        lastEventAt: toIso(lastEventAt),
      },
      catchup: {
        supported: isSuprema,
        intervalSeconds: Math.round(this.supremaCatchupIntervalMs / 1000),
        lastRunAt: toIso(catchupState?.lastRunAt),
        nextRunAt:
          isSuprema && streamState === 'CONNECTED' && catchupState
            ? toIso(catchupState.lastRunAt + this.supremaCatchupIntervalMs)
            : null,
        ok: catchupState ? catchupState.result.ok : null,
        recovered: catchupState?.result.inserted ?? 0,
        message: catchupState?.result.message ?? null,
      },
      last24h,
      lastPunch: last
        ? {
            source: last.source,
            punchTimeUtc: iso(last.punch_time_utc),
            storedAt: iso(last.stored_at),
          }
        : null,
    };
  }

  public async handleHikvisionPushForToken(
    token: string,
    payload: any,
  ): Promise<{ received: boolean; count: number }> {
    if (!isPushTokenShaped(token)) throw new NotFoundException('Unknown push URL');
    const rows = await this.db.query<any[]>(
      'SELECT * FROM devices WHERE push_token_hash = ? LIMIT 1',
      [hashPushToken(token)],
    );
    const device = rows?.[0] as DeviceEntity | undefined;
    if (!device || String(device.vendor).toUpperCase() !== 'HIKVISION') {
      throw new NotFoundException('Unknown push URL');
    }
    if (device.status === 'STOPPED') return { received: true, count: 0 };
    return this.handleHikvisionPush(payload, device);
  }

  /**
   * Ingests one pushed Hikvision event for `device` through the SAME path as the
   * pull poller (ingestHikvisionEvent), so a punch that arrives by both push
   * and pull has one fingerprint → one row, one webhook. Accepts the shapes
   * terminals send: JSON `{ dateTime, AccessControllerEvent: {...} }` (also from
   * a multipart `event_log` part or XML, see common/hikvision-push-body.ts) and
   * the ISAPI search shape (`AcsEvent` with `time` / `minor`).
   */
  public async handleHikvisionPush(
    payload: any,
    device: DeviceEntity,
  ): Promise<{ received: boolean; count: number }> {
    // Untrusted, unauthenticated-by-JWT input. Parse defensively (SEC-8).
    let rawData: any;
    try {
      rawData = typeof payload === 'string' ? JSON.parse(payload) : payload;
    } catch {
      return { received: false, count: 0 };
    }
    if (!rawData || typeof rawData !== 'object') {
      return { received: false, count: 0 };
    }
    // Any well-formed request on the terminal's own push URL (punch or heartbeat)
    // proves push is working, so pull can drop to its backup cadence.
    this.lastPushAt.set(device.id, Date.now());
    const record = toAcsRecord(rawData);
    if (!record) return { received: false, count: 0 };
    // Heartbeats / door / system events carry no employee: acknowledge, ingest nothing.
    if (!record.employeeNoString && !record.cardNo) return { received: true, count: 0 };

    // Bookmark: when HTTP Listening is switched on, a terminal re-sends its whole
    // stored history. Anything at/below the serial already collected (by pull, or
    // kept as a checkpoint across a purge) was ingested — and delivered — before:
    // acknowledge it so the terminal moves on, but never store or re-send it.
    // Push only READS the bookmark; pull alone advances it, so a punch push
    // missed can still be recovered by pull. No serial → fingerprint dedupe only.
    const serial = Number(record.serialNo);
    if (Number.isFinite(serial) && serial > 0) {
      const floor = await this.getSyncFloor(device.id);
      if (serial <= floor) return { received: true, count: 0 };
    }

    const r = await this.ingestHikvisionEvent(device, record, 'PUSH');
    return { received: true, count: r.inserted ? 1 : 0 };
  }

  // ─── Anviz (TC_B over TCP) ──────────────────────────────────────────────────

  private startAnvizCollection(): void {
    const tick = () => void this.sweepAnviz();
    setTimeout(tick, 3000);
    this.anvizTimer = setInterval(tick, this.anvizPollIntervalMs);
  }

  /** One pass over every collectable Anviz terminal (never overlaps itself). */
  private async sweepAnviz(): Promise<void> {
    if (this.anvizSweeping) return;
    this.anvizSweeping = true;
    try {
      const devices = await this.deviceRepo.findAll();
      const targets = devices.filter(
        (d) =>
          String(d.vendor).toUpperCase() === 'ANVIZ' &&
          !SUPREMA_HALTED_STATUSES.has(String(d.status ?? '').toUpperCase()) &&
          Boolean(d.host),
      );
      await Promise.allSettled(targets.map((d) => this.runAnvizCollection(d, 'interval')));
    } catch (err: unknown) {
      this.logger.warn(
        { error: err instanceof Error ? err.message : String(err) },
        'Anviz collection sweep failed',
      );
    } finally {
      this.anvizSweeping = false;
    }
  }

  /** ONLINE / OFFLINE from collection results (at most one write a minute when unchanged). */
  private async markAnvizStatus(device: DeviceEntity, online: boolean): Promise<void> {
    const status = String(device.status ?? '').toUpperCase();
    if (SUPREMA_HALTED_STATUSES.has(status)) return;
    const next = online ? 'ONLINE' : 'OFFLINE';
    const now = Date.now();
    const marked = this.anvizStatusMarkedAt.get(device.id);
    if (status === next && marked !== undefined && now - marked < 60_000) return;
    this.anvizStatusMarkedAt.set(device.id, now);
    try {
      await this.deviceRepo.updateStatus(device.id, next, new Date(now));
      device.status = next;
    } catch {
      // Status is cosmetic here; collection does not depend on it.
    }
  }

  /**
   * One Anviz collection pass: read the terminal clock and its NEW records,
   * store each through the shared idempotent save path, and only then let the
   * adapter mark them collected on the terminal. A punch that fails to save
   * aborts the pass before anything is marked, so it is read again next pass.
   * Never throws; never overlaps itself per terminal (null = already running).
   */
  public async runAnvizCollection(
    device: DeviceEntity,
    trigger: 'interval' | 'manual',
  ): Promise<AnvizPassState | null> {
    if (this.anvizRunning.has(device.id)) return null;
    this.anvizRunning.add(device.id);
    let inserted = 0;
    let duplicates = 0;
    let state: AnvizPassState;
    try {
      const res = await this.anvizAdapter.collectNew(
        this.toDeviceModel(device),
        async (events, _records, ctx) => {
          // Terminal clock error, from the clock read at the start of the pass.
          const terminal = ctx.terminalWall
            ? instantFromWallInZone(ctx.terminalWall, device.timezone)
            : null;
          const clockOffsetSeconds = terminal
            ? measureClockOffset(terminal.instant, ctx.readAt)
            : null;
          for (const ev of events) {
            const instant = new Date(ev.deviceTime);
            // History from before registration is Manual Sync's job; it is still
            // marked collected so the terminal does not offer it again.
            if (isBeforeCollectionStart(device.created_at, instant)) continue;
            const raw = (ev.rawPayload ?? {}) as Record<string, unknown>;
            const iso = String(raw['time'] ?? '');
            try {
              const outcome = await this.storeTerminalPunch(device, {
                vendorUserId: ev.vendorUserId,
                instant,
                wall: iso.slice(0, 19).replace('T', ' '),
                iso,
                vendorPunchType: ev.vendorPunchType,
                vendorVerificationType: ev.vendorVerificationType,
                source: 'PULL',
                vendorEventId: ev.vendorEventId || '',
                rawPayload: raw,
                measureClock: false,
                clockOffsetSeconds,
                metadata: { anvizPull: true, terminalTimeZone: device.timezone || 'UTC' },
                logMessage: 'Anviz punch persisted',
              });
              if (outcome === 'inserted') inserted++;
              else duplicates++;
            } catch (err: unknown) {
              throw new AnvizStoreError(
                `A punch could not be saved (${err instanceof Error ? err.message : String(err)}); it stays on the terminal and is read again on the next check.`,
              );
            }
          }
        },
      );
      state = {
        lastRunAt: Date.now(),
        ok: true,
        unreachable: false,
        read: res.read,
        inserted,
        duplicates,
        message: null,
      };
      this.lastPullAt.set(device.id, state.lastRunAt);
      await this.markAnvizStatus(device, true);
      if (inserted > 0) {
        this.logger.info(
          { deviceId: device.id, trigger, read: res.read, inserted, duplicates },
          'Anviz records collected',
        );
      }
    } catch (err: unknown) {
      const storeFailed = err instanceof AnvizStoreError;
      state = {
        lastRunAt: Date.now(),
        ok: false,
        unreachable: !storeFailed,
        read: 0,
        inserted,
        duplicates,
        message: err instanceof Error ? err.message : String(err),
      };
      this.lastPullAt.set(device.id, state.lastRunAt);
      if (!storeFailed) await this.markAnvizStatus(device, false);
      this.logger.warn(
        { deviceId: device.id, trigger, error: state.message },
        storeFailed ? 'Anviz punch could not be saved' : 'Anviz terminal not reachable',
      );
    } finally {
      this.anvizRunning.delete(device.id);
    }
    this.anvizState.set(device.id, state);
    return state;
  }

  /** Check now for an Anviz terminal: one collection pass, right away. */
  private async checkAnvizNow(device: DeviceEntity): Promise<{
    success: boolean;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string;
    events: PunchLogItem[];
    message?: string;
  }> {
    if (SUPREMA_HALTED_STATUSES.has(String(device.status ?? '').toUpperCase())) {
      throw new BadRequestException('Start the terminal first — it is stopped in the registry.');
    }
    const r = await this.runAnvizCollection(device, 'manual');
    if (!r) {
      return {
        success: true,
        syncedCount: 0,
        newCount: 0,
        duplicateCount: 0,
        deviceCode: device.device_code,
        events: await this.getLiveFeed(10, deviceOwnerScope(device)),
        message: 'A check of this terminal is already running — it finishes in a moment.',
      };
    }
    if (!r.ok)
      throw new ServiceUnavailableException(r.message ?? 'The terminal could not be read.');
    return {
      success: true,
      syncedCount: r.read,
      newCount: r.inserted,
      duplicateCount: r.duplicates,
      deviceCode: device.device_code,
      events: await this.getLiveFeed(10, deviceOwnerScope(device)),
    };
  }

  // ─── ZKTeco ADMS ("Cloud Server") push ──────────────────────────────────────
  // See zkteco-adms.ts for the protocol. The terminal names itself only by its
  // serial number (the protocol has no secret), so a request is accepted only
  // for a ZKTeco device whose push was turned on in the dashboard and whose
  // serial matches exactly one such device; anything else is a plain 404.

  /** The one push-enabled ZKTeco device with this serial number, else null. */
  private async findAdmsDevice(rawSerial: unknown): Promise<DeviceEntity | null> {
    const serial = normalizeAdmsSerial(rawSerial);
    if (!serial) return null;
    const rows = await this.db.query<any[]>(
      `SELECT * FROM devices
        WHERE serial_number = ? AND UPPER(vendor) = 'ZKTECO' AND push_token_hash IS NOT NULL
        LIMIT 2`,
      [serial],
    );
    if (!Array.isArray(rows) || rows.length !== 1) {
      if (Array.isArray(rows) && rows.length > 1) {
        this.logger.warn(
          { serial },
          'ZKTeco push refused: several push-enabled terminals share this serial number',
        );
      }
      return null;
    }
    const device = rows[0] as DeviceEntity;
    markAdmsSeen(device.id);
    this.lastPushAt.set(device.id, Date.now());
    await this.markAdmsOnline(device);
    return device;
  }

  /** A terminal that calls in is reachable: ONLINE (at most one write a minute). */
  private async markAdmsOnline(device: DeviceEntity): Promise<void> {
    const status = String(device.status ?? '').toUpperCase();
    if (SUPREMA_HALTED_STATUSES.has(status)) return; // never override a manual Stop
    const now = Date.now();
    const marked = this.admsOnlineMarkedAt.get(device.id);
    if (status === 'ONLINE' && marked !== undefined && now - marked < 60_000) return;
    this.admsOnlineMarkedAt.set(device.id, now);
    try {
      await this.deviceRepo.updateStatus(device.id, 'ONLINE', new Date(now));
    } catch {
      // Status is cosmetic here; collection does not depend on it.
    }
  }

  private async getAdmsStamp(deviceId: number): Promise<number | null> {
    try {
      const rows = await this.db.query<any[]>(
        'SELECT zk_attlog_stamp AS s FROM device_sync_checkpoints WHERE device_id = ? LIMIT 1',
        [deviceId],
      );
      const v = Array.isArray(rows) && rows[0] ? rows[0].s : null;
      const n = v == null ? NaN : Number(v);
      return Number.isSafeInteger(n) ? n : null;
    } catch {
      return null; // column/table missing: the terminal sends its log, dedupe holds
    }
  }

  /** Overwrites (never GREATEST): a reset/replaced terminal restarts its stamps lower. */
  private async saveAdmsStamp(deviceId: number, stamp: number): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO device_sync_checkpoints (device_id, zk_attlog_stamp)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE zk_attlog_stamp = VALUES(zk_attlog_stamp)`,
        [deviceId, stamp],
      );
    } catch {
      // Without the bookmark a reconnect re-sends rows; the fingerprint dedupes them.
    }
  }

  /** GET /iclock/cdata — handshake. Null → unknown terminal (404). */
  public async admsHandshake(query: Record<string, unknown>): Promise<string | null> {
    const device = await this.findAdmsDevice(query['SN']);
    if (!device) return null;
    const serial = normalizeAdmsSerial(query['SN'])!;
    return buildAdmsOptionsReply(serial, await this.getAdmsStamp(device.id));
  }

  /**
   * POST /iclock/cdata — an upload. ATTLOG rows are stored through the shared
   * idempotent save path; every other table is acknowledged and ignored. If any
   * row fails to save the reply is an error, so the terminal keeps the batch and
   * retries it (rows already saved are then duplicates) — and the bookmark is
   * only advanced after a batch was fully stored.
   */
  public async admsUpload(
    query: Record<string, unknown>,
    body: unknown,
  ): Promise<{ status: number; text: string } | null> {
    const device = await this.findAdmsDevice(query['SN']);
    if (!device) return null;
    if (admsTable(query['table']) !== 'ATTLOG') return { status: 200, text: 'OK' };
    if (String(device.status ?? '').toUpperCase() === 'STOPPED') {
      return { status: 200, text: 'OK' }; // stopped: acknowledged, nothing stored
    }

    const { records, skippedCount } = this.admsHandler.parseAttLogRecords(admsBodyText(body));
    let inserted = 0;
    let duplicates = 0;
    let skipped = skippedCount;
    let failed = 0;
    for (const record of records) {
      const time = instantFromWallInZone(record.time, device.timezone);
      // ADMS rows carry only the terminal's wall time; the instant comes from the
      // device's configured timezone. History from before registration (a fresh
      // terminal sends its whole log) is Manual Sync's job, not push's.
      if (!time || isBeforeCollectionStart(device.created_at, time.instant)) {
        skipped++;
        continue;
      }
      try {
        const outcome = await this.storeTerminalPunch(device, {
          vendorUserId: record.pin,
          instant: time.instant,
          wall: time.wall,
          iso: time.iso,
          vendorPunchType: record.status,
          vendorVerificationType: record.verify,
          source: 'PUSH',
          vendorEventId: `${device.serial_number}:${record.pin}:${time.wall}`,
          rawPayload: {
            line: record.line,
            pin: record.pin,
            time: time.iso,
            status: record.status,
            verify: record.verify,
            workcode: record.workcode ?? null,
          },
          // A backlog row only makes the offset more negative, and the estimate
          // keeps the largest sample (clock-drift.ts), so every row may count.
          measureClock: true,
          metadata: { admsPush: true, terminalTimeZone: device.timezone || 'UTC' },
          logMessage: 'ZKTeco push punch persisted',
        });
        if (outcome === 'inserted') inserted++;
        else duplicates++;
      } catch (err: unknown) {
        failed++;
        this.logger.warn(
          { deviceId: device.id, error: err instanceof Error ? err.message : String(err) },
          'Failed to store ZKTeco push punch',
        );
      }
    }

    if (failed > 0) {
      return { status: 503, text: 'ERROR: retry later' };
    }
    const stamp = parseAdmsStamp(query['Stamp']);
    if (stamp !== null) await this.saveAdmsStamp(device.id, stamp);
    if (inserted > 0 || skipped > 0) {
      this.logger.info(
        { deviceId: device.id, rows: records.length, inserted, duplicates, skipped },
        'ZKTeco push batch stored',
      );
    }
    return { status: 200, text: 'OK' };
  }

  /** GET /iclock/getrequest — heartbeat; hands over a queued command once. */
  public async admsPoll(query: Record<string, unknown>): Promise<string | null> {
    const device = await this.findAdmsDevice(query['SN']);
    if (!device) return null;
    const pending = this.admsPendingCommand.get(device.id);
    if (!pending) return 'OK';
    this.admsPendingCommand.delete(device.id);
    return pending.line;
  }

  /** POST /iclock/devicecmd — a command's result; logged, acknowledged. */
  public async admsCommandResult(
    query: Record<string, unknown>,
    body: unknown,
  ): Promise<string | null> {
    const device = await this.findAdmsDevice(query['SN']);
    if (!device) return null;
    const text = admsBodyText(body).slice(0, 200);
    this.logger.info({ deviceId: device.id, result: text }, 'ZKTeco command result');
    return 'OK';
  }

  /**
   * Check now for a ZKTeco push terminal: ask it to re-send its attendance rows
   * since collection started (at most the last 31 days). The terminal picks the
   * command up on its next poll and uploads through the normal path, so rows
   * already stored are duplicates and only missing ones are added.
   */
  private async queueAdmsResend(device: DeviceEntity): Promise<{
    success: boolean;
    syncedCount: number;
    newCount: number;
    duplicateCount: number;
    deviceCode: string;
    events: PunchLogItem[];
    message: string;
  }> {
    const pushOn =
      typeof (device as { push_token_hash?: unknown }).push_token_hash === 'string' &&
      (device as { push_token_hash?: string }).push_token_hash !== '';
    if (!pushOn) {
      throw new BadRequestException(
        'Turn on push for this ZKTeco terminal first — it sends its punches to the server.',
      );
    }
    if (!admsSeenRecently(device.id)) {
      throw new ServiceUnavailableException(
        "The terminal hasn't checked in recently. Check its Cloud Server (ADMS) settings and network.",
      );
    }
    const now = Date.now();
    const startMs = collectionStartMs(device.created_at);
    const from = new Date(Math.max(startMs ?? 0, now - 31 * 86_400_000));
    this.admsCommandSeq = (this.admsCommandSeq % 1_000_000) + 1;
    this.admsPendingCommand.set(device.id, {
      id: this.admsCommandSeq,
      line: buildAdmsAttlogQuery(this.admsCommandSeq, from, new Date(now), (d) =>
        wallTimeInZone(d, device.timezone),
      ),
    });
    return {
      success: true,
      syncedCount: 0,
      newCount: 0,
      duplicateCount: 0,
      deviceCode: device.device_code,
      events: await this.getLiveFeed(10, deviceOwnerScope(device)),
      message: `Asked the terminal to re-send its punches. It answers on its next check-in (within about ${ADMS_POLL_DELAY_SECONDS} seconds); only missing punches are added.`,
    };
  }

  /**
   * Purge THIS workspace's punch logs (attendance + raw) and the delivery
   * history of those punches. Rules:
   *  - needs an explicit `confirm` and a workspace — a platform-wide purge
   *    (unconfined platform admin) is refused, never an implicit bypass;
   *  - blocked on an expired subscription (platform admin in the workspace:
   *    allowed + audited);
   *  - webhooks still queued or in flight are NOT cancelled (their outbox rows
   *    and attempts are kept; the outbox row carries its own payload);
   *  - one transaction, so a failure never leaves a half-purged workspace;
   *  - always written to the audit log with the row counts.
   */
  public async purgeLogs(
    tenant: TenantContext | undefined,
    opts: { confirm?: boolean } = {},
  ): Promise<{ success: boolean; message: string; deleted: PurgeCounts }> {
    if (!opts.confirm) {
      throw new BadRequestException('Confirm the purge to continue.');
    }
    const active = tenant ? activeTenantScope(tenant) : null;
    if (!tenant || !active || active.all || active.tenantId == null) {
      throw new ForbiddenException(
        'Open a workspace to purge its punch logs — a platform-wide purge is not allowed.',
      );
    }
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'punches.purge',
    });

    const tenantId = active.tenantId;
    const deleted = await runInTransaction(this.db, async (conn) => {
      const tx = bindToConnection(conn);
      // Remember each terminal's high-water mark BEFORE its raw rows go, so a
      // restart resumes after it instead of re-importing (and re-sending) the
      // terminal's whole buffer.
      await this.recordSyncCheckpoints(tx, tenantId);
      // Fully-delivered outbox events of this workspace's punches, plus those
      // reached through its integrations' attempts. Everything else stays.
      const eventRows = await tx.query<any[]>(
        `SELECT o.event_id FROM outbox_events o
           JOIN attendance_logs a ON a.event_fingerprint = o.event_id
          WHERE a.tenant_id = ? AND ${FULLY_DELIVERED('o')}
         UNION
         SELECT o.event_id FROM outbox_events o
           JOIN delivery_attempts da ON da.outbox_event_id = o.event_id
           JOIN integrations i ON i.id = da.integration_id
          WHERE i.tenant_id = ? AND ${FULLY_DELIVERED('o')}`,
        [tenantId, tenantId],
      );
      const eventIds = eventRows.map((r) => String(r.event_id));
      let attempts = 0;
      let events = 0;
      for (let i = 0; i < eventIds.length; i += 1000) {
        const chunk = eventIds.slice(i, i + 1000);
        const marks = chunk.map(() => '?').join(', ');
        const da = await tx.query<any>(
          `DELETE FROM delivery_attempts WHERE outbox_event_id IN (${marks})`,
          chunk,
        );
        attempts += Number(da?.affectedRows ?? 0);
        const ob = await tx.query<any>(
          `DELETE FROM outbox_events WHERE event_id IN (${marks})`,
          chunk,
        );
        events += Number(ob?.affectedRows ?? 0);
      }
      const att = await tx.query<any>('DELETE FROM attendance_logs WHERE tenant_id = ?', [
        tenantId,
      ]);
      const raw = await tx.query<any>('DELETE FROM raw_punch_logs WHERE tenant_id = ?', [tenantId]);
      return {
        attendanceLogs: Number(att?.affectedRows ?? 0),
        rawLogs: Number(raw?.affectedRows ?? 0),
        outboxEvents: events,
        deliveryAttempts: attempts,
      };
    });

    this.audit?.record({
      tenantId,
      actorType: 'USER',
      actorId: String(tenant.userId),
      action: 'PUNCH_LOGS_PURGED',
      module: 'Punches',
      resourceType: 'tenant',
      resourceId: String(tenantId),
      description: `Purged ${deleted.attendanceLogs} punch log(s) and ${deleted.rawLogs} raw record(s) from the workspace.`,
      afterState: deleted,
      status: 'SUCCESS',
    });

    return { success: true, message: 'Workspace punch logs purged.', deleted };
  }

  /**
   * Delete one punch the caller's workspace owns (another tenant's or a missing
   * id → 404). Blocked on an expired subscription. Its delivery history goes
   * with it unless its webhook is still queued/in flight (never cancelled).
   * One transaction.
   */
  public async deletePunchLog(
    id: number,
    tenant?: TenantContext,
  ): Promise<{ success: boolean; id: number }> {
    const scope = tenant ? tenantScope(tenant, 'tenant_id') : { clause: '', params: [] };
    const rows = await this.db.query<any[]>(
      `SELECT id, event_fingerprint FROM attendance_logs WHERE id = ?${scope.clause ? ` AND ${scope.clause}` : ''} LIMIT 1`,
      [id, ...scope.params],
    );
    if (!rows?.[0]) throw new NotFoundException(`Punch record #${id} not found`);
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'punches.delete',
    });

    const fingerprint = rows[0].event_fingerprint as string | null | undefined;
    await runInTransaction(this.db, async (conn) => {
      const tx = bindToConnection(conn);
      if (fingerprint) {
        const ob = await tx.query<any[]>(
          `SELECT o.event_id FROM outbox_events o WHERE o.event_id = ? AND ${FULLY_DELIVERED('o')}`,
          [fingerprint],
        );
        if (ob.length > 0) {
          await tx.query('DELETE FROM delivery_attempts WHERE outbox_event_id = ?', [fingerprint]);
          await tx.query('DELETE FROM outbox_events WHERE event_id = ?', [fingerprint]);
        }
      }
      await tx.query(
        `DELETE FROM attendance_logs WHERE id = ?${scope.clause ? ` AND ${scope.clause}` : ''}`,
        [id, ...scope.params],
      );
    });
    return { success: true, id };
  }

  /**
   * @deprecated Publishes to the `attendance.normalized.v1` Kafka topic, which
   * no service in this platform consumes — it does not resend a webhook. Use
   * Punch Log Recovery (`POST /recovery/redeliver`). Kept for compatibility;
   * blocked on an expired subscription.
   */
  public async reemitToKafka(
    id: number,
    tenant?: TenantContext,
  ): Promise<{ success: boolean; eventId: string }> {
    const scope = tenant ? tenantScope(tenant, 'a.tenant_id') : { clause: '', params: [] };
    const rows = await this.db.query<any>(
      `SELECT a.*, d.device_code, o.code AS org_code FROM attendance_logs a
         JOIN devices d ON a.device_id = d.id
         LEFT JOIN organizations o ON o.id = a.organization_id
       WHERE (a.id = ? OR a.raw_log_id = ?)${scope.clause ? ` AND ${scope.clause}` : ''}`,
      [id, id, ...scope.params],
    );
    if (!rows || rows.length === 0) {
      throw new NotFoundException(`Punch record #${id} not found`);
    }
    const rec = rows[0];
    await enforceTenantActive({
      entitlements: this.entitlements,
      audit: this.audit,
      tenant,
      action: 'punches.reemit',
    });
    const eventId = randomUUID();

    await this.kafkaProducer.publish({
      topic: KAFKA_TOPICS.ATTENDANCE_NORMALIZED,
      key: rec.device_code,
      value: {
        eventId,
        schemaVersion: 1,
        organizationId: rec.org_code ?? String(rec.organization_id),
        employeeId: rec.employee_id,
        deviceId: rec.device_code,
        vendor: rec.vendor,
        punchTime: isoFromWallAndInstant(new Date(rec.punch_time), new Date(rec.punch_time_utc)),
        punchTimeUtc: new Date(rec.punch_time_utc).toISOString(),
        receivedAt: new Date(rec.received_at).toISOString(),
        punchType: rec.punch_type,
        verificationType: rec.verification_type,
        source: rec.source || 'REPLAY',
        eventFingerprint: rec.event_fingerprint,
        metadata: { replayedAt: new Date().toISOString() },
      },
    });

    return { success: true, eventId };
  }
}
