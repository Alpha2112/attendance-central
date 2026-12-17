import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server, type Socket, type AddressInfo } from 'node:net';
import { DeviceStatus, EventSource, type DeviceModel } from '@attendance/contracts';
import { AnvizDeviceAdapter } from '../adapter/anviz-adapter.js';
import {
  AnvizCommand,
  RECORD_SIZE,
  buildRequest,
  buildResponse,
  crc16,
  decodeRecord,
  decodeRecordInfo,
  recordSecondsToWall,
  takeResponses,
  wallToRecordSeconds,
} from '../client/tcb-protocol.js';

/** A record as the terminal stores it (14 bytes). */
function recordBytes(userId: number, wall: string, backup: number, type: number): Buffer {
  const b = Buffer.alloc(RECORD_SIZE);
  let u = userId;
  for (let i = 4; i >= 0; i--) {
    b[i] = u % 256;
    u = Math.floor(u / 256);
  }
  b.writeUInt32BE(wallToRecordSeconds(wall), 5);
  b[9] = backup;
  b[10] = type;
  return b;
}

/**
 * Fake Anviz terminal speaking TC_B over TCP: clock, info, model, record info,
 * paged ALL/NEW download and "clear first N new". Requests are parsed with the
 * request layout (no RET byte) and checked for a valid CRC.
 */
class FakeTerminal {
  public server!: Server;
  public port = 0;
  public records: Buffer[] = [];
  public newFrom = 0; // index of the first record still marked new
  public clears: number[] = [];
  /** [first request, last reply] per connection — sessions must not overlap. */
  public windows: Array<[number, number]> = [];
  public silent = false; // accept connections but never answer
  public realtimeNoise = false; // push an unsolicited 0x5F before each reply
  private cursor = 0;

  async start(): Promise<void> {
    this.server = createServer((sock) => this.onConn(sock));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise((r) => this.server.close(r));
  }

  private onConn(sock: Socket): void {
    const win: [number, number] = [0, 0];
    this.windows.push(win);
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 10) {
        const len = buf.readUInt16BE(6);
        const total = 8 + len + 2;
        if (buf.length < total) break;
        const frame = buf.subarray(0, total);
        buf = buf.subarray(total);
        if (crc16(frame.subarray(0, 8 + len)) !== frame.readUInt16LE(8 + len)) continue;
        if (this.silent) continue;
        const now = performance.now();
        if (!win[0]) win[0] = now;
        const cmd = frame[5]!;
        const data = frame.subarray(8, 8 + len);
        if (this.realtimeNoise) {
          sock.write(
            buildResponse(
              AnvizCommand.REALTIME_RECORD,
              0,
              recordBytes(9, '2026-12-16 10:00:00', 0, 0),
            ),
          );
        }
        sock.write(this.reply(cmd, data));
        win[1] = performance.now();
      }
    });
  }

  private reply(cmd: number, data: Buffer): Buffer {
    switch (cmd) {
      case AnvizCommand.GET_DATETIME:
        return buildResponse(cmd, 0, Buffer.from([26, 12, 16, 9, 30, 5]));
      case AnvizCommand.GET_INFO:
        return buildResponse(cmd, 0, Buffer.concat([Buffer.from('03.52.CT'), Buffer.alloc(10)]));
      case AnvizCommand.GET_DEVICE_TYPE:
        return buildResponse(cmd, 0, Buffer.from('W1CPRO\0\0'));
      case AnvizCommand.GET_RECORD_INFO: {
        const f = (n: number) => [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
        return buildResponse(
          cmd,
          0,
          Buffer.from([
            ...f(3),
            ...f(3),
            ...f(0),
            ...f(1),
            ...f(this.records.length),
            ...f(this.records.length - this.newFrom),
          ]),
        );
      }
      case AnvizCommand.DOWNLOAD_RECORDS: {
        const [param, want] = [data[0]!, data[1]!];
        if (param === 1) this.cursor = 0;
        else if (param === 2) this.cursor = this.newFrom;
        const page = this.records.slice(this.cursor, this.cursor + want);
        this.cursor += page.length;
        return buildResponse(cmd, 0, Buffer.concat([Buffer.from([page.length]), ...page]));
      }
      case AnvizCommand.CLEAR_RECORDS: {
        const n = (data[1]! << 16) | (data[2]! << 8) | data[3]!;
        this.clears.push(n);
        this.newFrom = Math.min(this.records.length, this.newFrom + n);
        return buildResponse(cmd, 0, Buffer.from([0, 0, 0, n & 0xff]));
      }
      default:
        return buildResponse(cmd, 0x01, Buffer.alloc(0));
    }
  }
}

const device = (port: number): DeviceModel =>
  ({
    id: '40',
    organizationId: '21',
    deviceCode: 'DEV-ANVIZ-01',
    name: 'Anviz Gate',
    vendor: 'ANVIZ',
    connectionMode: 'PULL',
    status: DeviceStatus.ONLINE,
    host: '127.0.0.1',
    port,
    timezone: 'Africa/Addis_Ababa', // UTC+3
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }) as DeviceModel;

describe('TC_B protocol', () => {
  it('CRC is CRC-16/MCRF4XX (standard check value)', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0x6f91);
  });

  it('frames: request layout, response parse, resync after garbage, bad CRC dropped', () => {
    const req = buildRequest(0x38, new Uint8Array(0), 0);
    expect([...req.subarray(0, 8)]).toEqual([0xa5, 0, 0, 0, 0, 0x38, 0, 0]);
    const good = buildResponse(0x38, 0, Buffer.from([26, 12, 16, 9, 0, 0]));
    const bad = Buffer.from(good);
    bad[10] = bad[10]! ^ 0xff;
    const { frames, rest } = takeResponses(
      Buffer.concat([Buffer.from([1, 2, 3]), bad, good, good.subarray(0, 5)]),
    );
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ ack: 0xb8, ret: 0 });
    expect(rest.length).toBe(5); // partial frame kept for the next chunk
  });

  it('decodes a record: 5-byte user id, wall time from 2000-01-02, card + OUT', () => {
    const r = decodeRecord(recordBytes(1234567, '2026-12-16 09:00:00', 0x08, 0x81));
    expect(r).toMatchObject({
      userId: '1234567',
      wall: '2026-12-16 09:00:00',
      verification: 'CARD',
      punchType: 'OUT', // low nibble 1; bit 7 (door) ignored
    });
    expect(recordSecondsToWall(0)).toBe('2000-01-02 00:00:00');
  });

  it('decodes record info as 3-byte big-endian counters', () => {
    const info = decodeRecordInfo(
      Buffer.from([0, 0, 5, 0, 0, 4, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 7]),
    );
    expect(info).toEqual({
      users: 5,
      fingerprints: 4,
      passwords: 0,
      cards: 1,
      allRecords: 256,
      newRecords: 7,
    });
  });
});

describe('AnvizDeviceAdapter against a fake terminal', () => {
  let t: FakeTerminal;
  let adapter: AnvizDeviceAdapter;

  beforeEach(async () => {
    t = new FakeTerminal();
    await t.start();
    adapter = new AnvizDeviceAdapter(undefined, { timeoutMs: 800 });
    for (let i = 0; i < 30; i++) {
      t.records.push(
        recordBytes(100 + (i % 3), `2026-12-16 08:${String(i).padStart(2, '0')}:00`, 0, i % 2),
      );
    }
  });
  afterEach(async () => {
    await t.stop();
  });

  it('connection test proves the Anviz protocol and reports model, firmware and counts', async () => {
    const r = await adapter.testConnection(device(t.port));
    expect(r.success).toBe(true);
    expect(r.firmwareVersion).toBe('03.52.CT');
    expect(r.details).toMatchObject({
      model: 'W1CPRO',
      terminalTime: '2026-12-16 09:30:05',
      storedRecords: 30,
      uncollectedRecords: 30,
    });
  });

  it('something that is not an Anviz terminal, or nothing at all, fails clearly', async () => {
    t.silent = true;
    const r = await adapter.testConnection(device(t.port));
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not as an Anviz terminal/);
    await t.stop();
    const down = await adapter.testConnection(device(t.port));
    expect(down.error).toMatch(/could not be reached/);
    await t.start(); // afterEach stops it
  });

  it('collects NEW records in pages, stores them, then marks exactly that many collected', async () => {
    const seen: string[] = [];
    const r = await adapter.collectNew(device(t.port), async (events) => {
      seen.push(...events.map((e) => e.deviceTime));
    });
    expect(r).toMatchObject({ read: 30, cleared: 30, terminalWall: '2026-12-16 09:30:05' });
    expect(t.clears).toEqual([30]);
    // Terminal wall 08:00 in Addis Ababa (UTC+3) is 05:00 UTC.
    expect(seen[0]).toBe('2026-12-16T05:00:00.000Z');
    // Next pass: nothing new.
    expect((await adapter.collectNew(device(t.port), async () => {})).read).toBe(0);
  });

  it('a store failure marks nothing, so the same records are read again next pass', async () => {
    await expect(
      adapter.collectNew(device(t.port), async () => {
        const e = new Error('db down');
        e.name = 'AnvizStoreError';
        throw e;
      }),
    ).rejects.toThrow('db down');
    expect(t.clears).toEqual([]);
    expect((await adapter.collectNew(device(t.port), async () => {})).read).toBe(30);
  });

  it('respects the per-pass limit and continues next pass', async () => {
    const first = await adapter.collectNew(device(t.port), async () => {}, 10);
    expect(first.read).toBe(10);
    const second = await adapter.collectNew(device(t.port), async () => {}, 100);
    expect(second.read).toBe(20);
    expect(t.clears).toEqual([10, 20]);
  });

  it('Manual Sync reads the whole log read-only (new marks untouched) with real instants', async () => {
    const res = await adapter.fetchLogs(device(t.port));
    expect(res.events).toHaveLength(30);
    expect(res.hasMore).toBe(false);
    expect(t.clears).toEqual([]);
    expect(res.events[1]).toMatchObject({
      vendorUserId: '101',
      vendorPunchType: 'OUT',
      vendorVerificationType: 'FINGERPRINT',
      source: EventSource.PULL,
      deviceTime: '2026-12-16T05:01:00.000Z',
    });
    expect((res.events[1]!.rawPayload as Record<string, unknown>)['time']).toBe(
      '2026-12-16T08:01:00+03:00',
    );
    expect((await adapter.fetchLogs(device(t.port), { lastLogIndex: 30 })).events).toEqual([]);
  });

  it('ignores unsolicited real-time frames between replies', async () => {
    t.realtimeNoise = true;
    expect((await adapter.collectNew(device(t.port), async () => {})).read).toBe(30);
  });

  it('never opens two sessions to the same terminal at once', async () => {
    await Promise.all([
      adapter.testConnection(device(t.port)),
      adapter.collectNew(device(t.port), async () => {}),
      adapter.fetchLogs(device(t.port)),
    ]);
    const used = t.windows.filter((w) => w[0] > 0).sort((a, b) => a[0] - b[0]);
    expect(used).toHaveLength(3);
    for (let i = 1; i < used.length; i++)
      expect(used[i]![0]).toBeGreaterThanOrEqual(used[i - 1]![1]);
  });

  it('reads the terminal clock as an instant in the device timezone', async () => {
    const clock = await adapter.getClock(device(t.port));
    expect(clock.deviceTime.toISOString()).toBe('2026-12-16T06:30:05.000Z');
  });
});
