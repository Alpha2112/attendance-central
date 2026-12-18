import {
  type RawAttendanceEvent,
  type DeviceModel,
  DeviceVendor,
  EventSource,
} from '@attendance/contracts';
import { type ZKAdmsLogRecord } from '../types/zkteco.types.js';
import { type AppLogger } from '@attendance/logging';
import { randomUUID } from 'node:crypto';

export interface AdmsPushParseResult {
  events: RawAttendanceEvent[];
  validCount: number;
  skippedCount: number;
  responseBody: string;
}

/**
 * Handles and parses incoming HTTP push data from ZKTeco devices configured in ADMS / ICLOCK mode.
 */
export class ZKTecoAdmsPushHandler {
  constructor(private readonly logger?: AppLogger) {}

  /**
   * Parses the ATTLOG rows of POST /iclock/cdata?table=ATTLOG into records whose
   * `time` is the terminal's WALL clock reading (`YYYY-MM-DD HH:MM:SS`), exactly
   * as sent. ADMS rows carry no timezone: the caller turns the wall time into an
   * instant with the device's configured timezone — never the server's zone.
   * Rows without a PIN or with an impossible time are counted as skipped.
   */
  public parseAttLogRecords(bodyText: string): {
    records: Array<ZKAdmsLogRecord & { line: string }>;
    skippedCount: number;
  } {
    const records: Array<ZKAdmsLogRecord & { line: string }> = [];
    let skippedCount = 0;
    for (const raw of String(bodyText ?? '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const record = this.parseLine(line);
      const wall = record ? normalizeAdmsWallTime(record.time) : null;
      if (!record || !record.pin || !wall) {
        skippedCount++;
        continue;
      }
      records.push({ ...record, time: wall, line });
    }
    return { records, skippedCount };
  }

  /**
   * Parses raw text body from POST /iclock/cdata?table=ATTLOG.
   *
   * `deviceTime` is the wall reading tagged as UTC (`…Z`) — the legacy adapter
   * contract has no zone; the API's ADMS receiver uses parseAttLogRecords and
   * the device timezone instead. Never parsed in the server's local timezone.
   */
  public parseAttLogBody(device: DeviceModel, bodyText: string): AdmsPushParseResult {
    const { records, skippedCount } = this.parseAttLogRecords(bodyText);
    const events: RawAttendanceEvent[] = records.map((record) => ({
      eventId: randomUUID(),
      schemaVersion: 1,
      tenantId: device.tenantId ?? undefined,
      organizationId: device.organizationId,
      branchId: device.branchId ?? undefined,
      deviceId: device.id,
      deviceSerialNumber: device.serialNumber ?? `DEV-${device.id}`,
      vendor: DeviceVendor.ZKTECO,
      adapter: 'zkteco-adms',
      vendorUserId: record.pin,
      deviceTime: `${record.time.replace(' ', 'T')}.000Z`,
      receivedAt: new Date().toISOString(),
      vendorPunchType: record.status || '0',
      vendorVerificationType: record.verify || '1',
      source: EventSource.PUSH,
      rawPayload: {
        line: record.line,
        pin: record.pin,
        time: record.time,
        status: record.status,
        verify: record.verify,
        workcode: record.workcode,
      },
    }));
    if (skippedCount > 0) {
      this.logger?.warn({ skippedCount }, 'Skipped unparseable ZKTeco ADMS log rows');
    }
    return {
      events,
      validCount: events.length,
      skippedCount,
      responseBody: `OK: ${events.length}`,
    };
  }

  /**
   * Parses a single ADMS log row. Supports key-value, tab-separated, and space-separated formats.
   */
  private parseLine(line: string): ZKAdmsLogRecord | null {
    // 1. Key-value format (e.g. PIN=457\tCHECKTIME=... or PIN=457 CHECKTIME=...)
    if (/^\s*[A-Za-z]+=/.test(line)) {
      // Fields are tab separated; a value may itself contain a space
      // (CHECKTIME=2026-12-16 08:30:00), so only fall back to spaces when the
      // row has no tabs, and then re-join a bare "HH:MM:SS" onto its date.
      const tokens = line.includes('\t') ? line.split('\t') : line.split(/\s+(?=[A-Za-z]+=)/);
      const kv: Record<string, string> = {};
      for (const token of tokens) {
        const eqIdx = token.indexOf('=');
        if (eqIdx !== -1) {
          const k = token.substring(0, eqIdx).trim().toUpperCase();
          const v = token.substring(eqIdx + 1).trim();
          kv[k] = v;
        }
      }
      if (kv['PIN'] || kv['USERID']) {
        return {
          pin: kv['PIN'] || kv['USERID'] || '',
          time: kv['CHECKTIME'] || kv['TIME'] || '',
          status: kv['CHECKTYPE'] || kv['STATUS'] || '0',
          verify: kv['VERIFYCODE'] || kv['VERIFY'] || '1',
          workcode: kv['WORKCODE'],
        };
      }
    }

    // 2. Tab separated format: PIN \t TIME \t STATUS \t VERIFY
    if (line.includes('\t')) {
      const parts = line.split('\t');
      return {
        pin: parts[0]?.trim() || '',
        time: parts[1]?.trim() || '',
        status: parts[2]?.trim() || '0',
        verify: parts[3]?.trim() || '1',
        workcode: parts[4]?.trim(),
      };
    }

    // 3. Fallback space-separated format: 457 2026-08-16 08:30:00 0 1
    const match = line.match(/^(\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+(\d+)\s+(\d+)/);
    if (match) {
      return {
        pin: match[1] || '',
        time: match[2] || '',
        status: match[3] || '0',
        verify: match[4] || '1',
      };
    }

    return null;
  }
}

/**
 * `YYYY-MM-DD HH:MM:SS` (a `T` separator is accepted) when it is a real calendar
 * time, else null — Date would silently roll 2026-13-45 over.
 */
export function normalizeAdmsWallTime(value: string | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const probe = new Date(`${m[1]}T${m[2]}Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 19) !== `${m[1]}T${m[2]}`) {
    return null;
  }
  return `${m[1]} ${m[2]}`;
}
