import {
  type AttendanceDeviceAdapter,
  type DeviceModel,
  DeviceVendor,
  DeviceStatus,
  DeviceCapability,
  type ConnectionTestResult,
  type SyncCursor,
  type FetchLogsResult,
  type DeviceClock,
  type RawAttendanceEvent,
  EventSource,
  instantFromWallInZone,
  wallTimeInZone,
} from '@attendance/contracts';
import { type AppLogger } from '@attendance/logging';
import { AnvizSession } from '../client/anviz-client.js';
import { type AnvizRecord } from '../client/tcb-protocol.js';

export interface AnvizAdapterOptions {
  /** Terminal communication port (Anviz default 5010). */
  defaultPort?: number;
  timeoutMs?: number;
}

/** Passed to the store callback: the terminal clock read at the start of the pass. */
export interface AnvizPassContext {
  terminalWall: string | null;
  readAt: Date;
}

/** One collection pass over the terminal's NEW records. */
export interface AnvizCollectResult {
  /** Records read from the terminal this pass. */
  read: number;
  /** Records marked collected on the terminal (only after they were handled). */
  cleared: number;
  /** The terminal clock at the start of the pass (wall time), if read. */
  terminalWall: string | null;
}

/**
 * Anviz terminals over the TC_B protocol on TCP (default port 5010).
 *
 * Collection (recommended for on-premises terminals): the server pulls the
 * terminal's NEW records on a short cycle, stores them, and only THEN marks
 * exactly that many records collected on the terminal. A record that could not
 * be stored stays "new" and is read again next cycle — at-least-once, with the
 * fingerprint dedupe making a re-read harmless. Manual Sync reads the whole log
 * (read-only, nothing is marked).
 *
 * One session per terminal at a time: many terminals accept a single TCP client,
 * so concurrent callers (poller, Check now, Manual Sync) are queued per address.
 */
/**
 * Per-terminal session queue, shared by every adapter instance in the process
 * (the collector, connection tests and Manual Sync each hold their own adapter).
 */
const SESSION_LOCKS = new Map<string, Promise<unknown>>();

export class AnvizDeviceAdapter implements AttendanceDeviceAdapter {
  public readonly vendor = DeviceVendor.ANVIZ;
  public readonly capabilities: readonly DeviceCapability[] = [
    DeviceCapability.PULL_LOGS,
    DeviceCapability.CLOCK_READ,
    DeviceCapability.CLOCK_WRITE,
    DeviceCapability.DEVICE_STATUS,
    DeviceCapability.FINGERPRINT,
    DeviceCapability.CARD,
    DeviceCapability.PIN,
  ];

  private readonly defaultPort: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly logger?: AppLogger,
    options?: AnvizAdapterOptions,
  ) {
    this.defaultPort = options?.defaultPort ?? 5010;
    this.timeoutMs = options?.timeoutMs ?? 5000;
  }

  private address(device: DeviceModel): { host: string; port: number } {
    const host = String(device.host ?? '').trim();
    if (!host) throw new Error('Enter the terminal’s IP address first.');
    return { host, port: Number(device.port) || this.defaultPort };
  }

  private deviceCode(device: DeviceModel): number {
    const raw = (device.metadata as Record<string, unknown> | undefined)?.['anvizDeviceId'];
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : 0; // 0 = broadcast
  }

  /** Runs `fn` in a fresh session, one session per terminal address at a time. */
  public async withSession<T>(
    device: DeviceModel,
    fn: (s: AnvizSession) => Promise<T>,
  ): Promise<T> {
    const { host, port } = this.address(device);
    const key = `${host}:${port}`;
    const previous = SESSION_LOCKS.get(key) ?? Promise.resolve();
    const run = async (): Promise<T> => {
      const session = new AnvizSession(
        { host, port, deviceId: this.deviceCode(device), timeoutMs: this.timeoutMs },
        this.logger,
      );
      try {
        await session.connect();
        return await fn(session);
      } finally {
        await session.close();
      }
    };
    const next = previous.then(run, run);
    const settled = next.catch(() => undefined);
    SESSION_LOCKS.set(key, settled);
    void settled.then(() => {
      if (SESSION_LOCKS.get(key) === settled) SESSION_LOCKS.delete(key);
    });
    return next;
  }

  private unreachable(device: DeviceModel, err: unknown): string {
    const { host, port } = (() => {
      try {
        return this.address(device);
      } catch {
        return { host: '?', port: this.defaultPort };
      }
    })();
    const msg = err instanceof Error ? err.message : String(err);
    if (/No reply to Anviz command/.test(msg)) {
      return `Something answered at ${host}:${port}, but not as an Anviz terminal. Check the IP address and the terminal’s communication port (default 5010).`;
    }
    return `The terminal at ${host}:${port} could not be reached. Check the IP address and port (Anviz default 5010) and that it is on the same network.`;
  }

  public async testConnection(device: DeviceModel): Promise<ConnectionTestResult> {
    try {
      this.address(device);
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
    const started = Date.now();
    try {
      // The clock read proves the terminal speaks the Anviz protocol.
      const info = await this.withSession(device, async (s) => ({
        clock: await s.getDateTime(),
        firmware: await s.getFirmware(),
        model: await s.getModel(),
        records: await s.getRecordInfo().catch(() => null),
      }));
      return {
        success: true,
        latencyMs: Date.now() - started,
        firmwareVersion: info.firmware,
        details: {
          model: info.model ?? null,
          terminalTime: info.clock,
          users: info.records?.users ?? null,
          storedRecords: info.records?.allRecords ?? null,
          uncollectedRecords: info.records?.newRecords ?? null,
        },
      };
    } catch (err: unknown) {
      this.logger?.debug?.(
        { deviceCode: device.deviceCode, error: err instanceof Error ? err.message : String(err) },
        'Anviz connection test failed',
      );
      return { success: false, error: this.unreachable(device, err) };
    }
  }

  public async getStatus(device: DeviceModel): Promise<DeviceStatus> {
    const r = await this.testConnection(device);
    return r.success ? DeviceStatus.ONLINE : DeviceStatus.OFFLINE;
  }

  public async getClock(device: DeviceModel): Promise<DeviceClock> {
    const wall = await this.withSession(device, (s) => s.getDateTime());
    const serverTime = new Date();
    const t = instantFromWallInZone(wall, device.timezone);
    if (!t) throw new Error('The terminal returned an invalid date/time');
    const driftSeconds = Math.round((t.instant.getTime() - serverTime.getTime()) / 1000);
    return {
      deviceTime: t.instant,
      serverTime,
      driftSeconds,
      synchronized: Math.abs(driftSeconds) <= 60,
    };
  }

  /** Sets the terminal clock to `targetTime` shown in the device timezone. */
  public async setClock(device: DeviceModel, targetTime: Date): Promise<void> {
    const wall = wallTimeInZone(targetTime, device.timezone);
    await this.withSession(device, (s) => s.setDateTime(wall));
  }

  /** A terminal record as a raw event: the instant comes from the device timezone. */
  public toRawEvent(
    device: DeviceModel,
    record: AnvizRecord,
    source: EventSource,
  ): RawAttendanceEvent | null {
    const t = instantFromWallInZone(record.wall, device.timezone);
    if (!t || record.userId === '0') return null;
    return {
      eventId: `${device.id}:${record.userId}:${record.seconds}`,
      schemaVersion: 1,
      tenantId: device.tenantId ?? undefined,
      organizationId: device.organizationId,
      branchId: device.branchId ?? undefined,
      deviceId: device.id,
      deviceSerialNumber: device.serialNumber ?? undefined,
      vendor: DeviceVendor.ANVIZ,
      adapter: 'anviz-tcb',
      vendorUserId: record.userId,
      vendorEventId: `${record.userId}:${record.seconds}`,
      deviceTime: t.instant.toISOString(),
      receivedAt: new Date().toISOString(),
      vendorPunchType: record.punchType,
      vendorVerificationType: record.verification,
      source,
      rawPayload: {
        record: record.raw,
        userId: record.userId,
        time: t.iso,
        backupCode: record.backupCode,
        typeCode: record.typeCode,
        workCode: record.workCode,
      },
    } as RawAttendanceEvent;
  }

  /**
   * Manual Sync: reads the terminal's WHOLE log in one session (read-only — the
   * "new" marks are not touched) and returns every punch. The log is a stream,
   * so there is no second page: a later call at a non-zero position is empty.
   */
  public async fetchLogs(device: DeviceModel, cursor?: SyncCursor): Promise<FetchLogsResult> {
    if ((cursor?.lastLogIndex ?? 0) > 0) return { events: [], hasMore: false, nextCursor: cursor };
    try {
      const records = await this.withSession(device, (s) => s.downloadRecords('ALL'));
      const events = records
        .map((r) => this.toRawEvent(device, r, EventSource.PULL))
        .filter((e): e is RawAttendanceEvent => e !== null);
      return { events, hasMore: false, nextCursor: { lastLogIndex: records.length } };
    } catch (err) {
      throw new Error(this.unreachable(device, err));
    }
  }

  /**
   * One collection pass: read the terminal clock, then up to `max` NEW records;
   * hand them to `store` (which persists them and resolves only when every one
   * is safely handled); only then mark that many collected on the terminal. If
   * `store` throws, nothing is marked and the records are read again next pass.
   */
  public async collectNew(
    device: DeviceModel,
    store: (
      events: RawAttendanceEvent[],
      records: AnvizRecord[],
      context: AnvizPassContext,
    ) => Promise<void>,
    max = 500,
  ): Promise<AnvizCollectResult> {
    try {
      return await this.withSession(device, async (s) => {
        const terminalWall = await s.getDateTime().catch(() => null);
        const readAt = new Date();
        const records = await s.downloadRecords('NEW', max);
        if (records.length === 0) return { read: 0, cleared: 0, terminalWall };
        const events = records
          .map((r) => this.toRawEvent(device, r, EventSource.PULL))
          .filter((e): e is RawAttendanceEvent => e !== null);
        await store(events, records, { terminalWall, readAt });
        await s.clearNewRecords(records.length);
        return { read: records.length, cleared: records.length, terminalWall };
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AnvizStoreError') throw err;
      throw new Error(this.unreachable(device, err));
    }
  }
}

/** Thrown by a `collectNew` store callback when a record could not be saved. */
export class AnvizStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnvizStoreError';
  }
}
