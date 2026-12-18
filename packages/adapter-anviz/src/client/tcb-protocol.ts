/**
 * Anviz TC_B communication protocol (v2.5) — pure framing / decoding.
 *
 * Built from two independent open implementations that agree byte-for-byte
 * (coyotevz/anviz, BSD; and an implementation verified on a W1C Pro, firmware
 * 03.52): no code copied.
 *
 *  Request : A5 | CH (4, BE) | CMD | LEN (2, BE) | DATA | CRC16 (2, LE)
 *  Response: A5 | CH (4, BE) | ACK = CMD + 0x80 | RET | LEN (2, BE) | DATA | CRC16 (2, LE)
 *  CRC16   : reflected poly 0x8408, init 0xFFFF, no final XOR (CRC-16/MCRF4XX),
 *            over every byte before it, STX included.
 *  CH = 0  : broadcast — every terminal answers, so the device code need not be known.
 */

export const STX = 0xa5;

export const AnvizCommand = {
  GET_INFO: 0x30,
  GET_DATETIME: 0x38,
  SET_DATETIME: 0x39,
  GET_RECORD_INFO: 0x3c,
  DOWNLOAD_RECORDS: 0x40,
  GET_DEVICE_ID: 0x46,
  GET_DEVICE_TYPE: 0x48,
  CLEAR_RECORDS: 0x4e,
  /** Unsolicited real-time record pushed by the terminal (never a reply). */
  REALTIME_RECORD: 0x5f,
} as const;

/** Download parameter: first page of ALL records / of NEW records / next page. */
export const DownloadMode = { CONTINUE: 0, ALL: 1, NEW: 2 } as const;

/** Records per download page (protocol maximum). */
export const RECORDS_PER_PAGE = 25;
export const RECORD_SIZE = 14;

export const RETURN_CODES: Record<number, string> = {
  0x00: 'OK',
  0x01: 'failed',
  0x04: 'users full',
  0x05: 'no users',
  0x06: 'user does not exist',
  0x08: 'capture timeout',
  0x0a: 'user already exists',
  0x0b: 'fingerprint already exists',
  0x0f: 'blocked',
};

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1;
    table.push(c & 0xffff);
  }
  return table;
})();

/** CRC-16/MCRF4XX (check value for "123456789" is 0x6F91). */
export function crc16(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const b of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ b) & 0xff]!;
  return crc & 0xffff;
}

export function buildRequest(
  command: number,
  data: Uint8Array = new Uint8Array(0),
  ch = 0,
): Buffer {
  const frame = Buffer.alloc(8 + data.length + 2);
  frame[0] = STX;
  frame.writeUInt32BE(ch >>> 0, 1);
  frame[5] = command & 0xff;
  frame.writeUInt16BE(data.length, 6);
  Buffer.from(data).copy(frame, 8);
  frame.writeUInt16LE(crc16(frame.subarray(0, 8 + data.length)), 8 + data.length);
  return frame;
}

export interface AnvizResponse {
  ch: number;
  ack: number;
  ret: number;
  data: Buffer;
}

/**
 * Takes complete response frames off the front of `buffer`. Bytes before an STX
 * are dropped (re-sync); a frame with a bad CRC is dropped from its STX on.
 * Returns the frames and the unconsumed remainder (a partial frame).
 */
export function takeResponses(buffer: Buffer): { frames: AnvizResponse[]; rest: Buffer } {
  const frames: AnvizResponse[] = [];
  let buf = buffer;
  for (;;) {
    const start = buf.indexOf(STX);
    if (start < 0) return { frames, rest: Buffer.alloc(0) };
    if (start > 0) buf = buf.subarray(start);
    if (buf.length < 9) return { frames, rest: buf };
    const len = buf.readUInt16BE(7);
    const total = 9 + len + 2;
    if (buf.length < total) return { frames, rest: buf };
    const expected = buf.readUInt16LE(9 + len);
    if (crc16(buf.subarray(0, 9 + len)) !== expected) {
      buf = buf.subarray(1); // corrupt: resync on the next STX
      continue;
    }
    frames.push({
      ch: buf.readUInt32BE(1),
      ack: buf[5]!,
      ret: buf[6]!,
      data: Buffer.from(buf.subarray(9, 9 + len)),
    });
    buf = buf.subarray(total);
  }
}

/** Test helper / simulator: a response frame as a terminal would send it. */
export function buildResponse(command: number, ret: number, data: Uint8Array, ch = 0): Buffer {
  const frame = Buffer.alloc(9 + data.length + 2);
  frame[0] = STX;
  frame.writeUInt32BE(ch >>> 0, 1);
  frame[5] = (command + 0x80) & 0xff;
  frame[6] = ret & 0xff;
  frame.writeUInt16BE(data.length, 7);
  Buffer.from(data).copy(frame, 9);
  frame.writeUInt16LE(crc16(frame.subarray(0, 9 + data.length)), 9 + data.length);
  return frame;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Record times are seconds since 2000-01-02 00:00:00 on the terminal's own
 * clock (both implementations found the spec's "2000-01-01" one day off). The
 * result is a WALL time — turned into an instant with the device timezone.
 */
const RECORD_EPOCH_MS = Date.UTC(2000, 0, 2, 0, 0, 0);

export function recordSecondsToWall(seconds: number): string {
  const d = new Date(RECORD_EPOCH_MS + seconds * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function wallToRecordSeconds(wall: string): number {
  const ms = Date.parse(`${wall.replace(' ', 'T')}Z`);
  return Math.round((ms - RECORD_EPOCH_MS) / 1000);
}

export interface AnvizRecord {
  /** Enrolled user id on the terminal (5-byte number), as a string. */
  userId: string;
  /** Raw seconds field — with userId, identifies the record on the terminal. */
  seconds: number;
  /** Terminal wall clock `YYYY-MM-DD HH:MM:SS`. */
  wall: string;
  /** How the user verified (backup code byte). */
  backupCode: number;
  /** Attendance state byte (low nibble = state index; bit 7 = door-open flag). */
  typeCode: number;
  workCode: number;
  /** Canonical punch type (IN / OUT / BREAK_OUT / BREAK_IN / UNKNOWN). */
  punchType: string;
  /** Canonical verification (FINGERPRINT / PIN / CARD / UNKNOWN). */
  verification: string;
  raw: string;
}

/**
 * Verification from the backup code. Firmware differs: some report an index
 * (0/1 fingerprint, 2 password, 3 card), others a bitmask (bit0/bit1
 * fingerprint, bit2 password, bit3 card — 0x08 is a card on a W1C Pro). Only
 * the readings both agree on are mapped; anything else stays UNKNOWN and the
 * raw byte is kept with the punch.
 */
export function anvizVerification(code: number): string {
  if (code === 0x08) return 'CARD'; // bitmask bit3 (index 8 does not exist)
  if (code === 0x04) return 'PIN'; // bitmask bit2 (index 4 does not exist)
  if (code === 0 || code === 1) return 'FINGERPRINT'; // index FP1/FP2, bitmask FP1
  return 'UNKNOWN'; // 2 / 3 mean different things per firmware
}

/** Punch type from the state byte's low nibble (bit 7 is a door flag). */
export function anvizPunchType(typeCode: number): string {
  switch (typeCode & 0x0f) {
    case 0:
      return 'IN';
    case 1:
      return 'OUT';
    case 2:
      return 'BREAK_OUT';
    case 3:
      return 'BREAK_IN';
    default:
      return 'UNKNOWN';
  }
}

function readUIntBE(buf: Buffer, offset: number, length: number): number {
  let v = 0;
  for (let i = 0; i < length; i++) v = v * 256 + buf[offset + i]!;
  return v;
}

export function decodeRecord(buf: Buffer, offset = 0): AnvizRecord {
  const rec = buf.subarray(offset, offset + RECORD_SIZE);
  const seconds = rec.readUInt32BE(5);
  const backupCode = rec[9]!;
  const typeCode = rec[10]!;
  return {
    userId: String(readUIntBE(rec, 0, 5)),
    seconds,
    wall: recordSecondsToWall(seconds),
    backupCode,
    typeCode,
    workCode: readUIntBE(rec, 11, 3),
    punchType: anvizPunchType(typeCode),
    verification: anvizVerification(backupCode),
    raw: rec.toString('hex'),
  };
}

/** Download reply: first byte = record count, then count × 14-byte records. */
export function decodeRecordPage(data: Buffer): AnvizRecord[] {
  if (data.length === 0) return [];
  const count = Math.min(data[0]!, Math.floor((data.length - 1) / RECORD_SIZE));
  const out: AnvizRecord[] = [];
  for (let i = 0; i < count; i++) out.push(decodeRecord(data, 1 + i * RECORD_SIZE));
  return out;
}

export interface AnvizRecordInfo {
  users: number;
  fingerprints: number;
  passwords: number;
  cards: number;
  allRecords: number;
  newRecords: number;
}

/** 0x3C reply: six 3-byte big-endian counters. */
export function decodeRecordInfo(data: Buffer): AnvizRecordInfo {
  const f = (i: number) => (data.length >= (i + 1) * 3 ? readUIntBE(data, i * 3, 3) : 0);
  return {
    users: f(0),
    fingerprints: f(1),
    passwords: f(2),
    cards: f(3),
    allRecords: f(4),
    newRecords: f(5),
  };
}

/** 0x38 reply / 0x39 payload: year−2000, month, day, hour, minute, second. */
export function decodeDateTime(data: Buffer): string | null {
  if (data.length < 6) return null;
  const [y, mo, d, h, mi, s] = [...data.subarray(0, 6)] as number[];
  const wall = `${2000 + y!}-${pad(mo!)}-${pad(d!)} ${pad(h!)}:${pad(mi!)}:${pad(s!)}`;
  const probe = new Date(`${wall.replace(' ', 'T')}Z`);
  return Number.isNaN(probe.getTime()) ? null : wall;
}

export function encodeDateTime(wall: string): Buffer {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(wall);
  if (!m) throw new Error(`Invalid wall time ${wall}`);
  return Buffer.from([
    Number(m[1]) - 2000,
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ]);
}

/** ASCII field (firmware / model), trimmed of NULs and padding. */
export function decodeAscii(data: Buffer, start = 0, end = data.length): string {
  return data
    .subarray(start, end)
    .toString('latin1')
    .replace(/[\0\xff]+/g, ' ')
    .trim();
}
