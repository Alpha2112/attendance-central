import { describe, it, expect } from 'vitest';
import {
  parseTerminalWallTime,
  wallTimeInZone,
  isoInZone,
  isoFromWallAndInstant,
  formatWallTime,
  checkTerminalZone,
} from '../normalization/terminal-time.js';

describe('terminal time — one rule for every ingestion path', () => {
  it('keeps the terminal reading and its offset exactly', () => {
    expect(parseTerminalWallTime('2026-12-16T18:49:12+04:00')).toEqual({
      wall: '2026-12-16 18:49:12',
      iso: '2026-12-16T18:49:12+04:00',
      offset: '+04:00',
    });
    expect(parseTerminalWallTime('2026-12-16T18:49:12.5+0300')?.iso).toBe(
      '2026-12-16T18:49:12+03:00',
    );
    expect(parseTerminalWallTime('2026-12-16T15:49:12Z')?.offset).toBe('+00:00');
  });

  it('rejects values without an offset and impossible dates', () => {
    expect(parseTerminalWallTime('2026-12-16T18:49:12')).toBeNull();
    expect(parseTerminalWallTime('2026-02-30T10:00:00+03:00')).toBeNull();
    expect(parseTerminalWallTime(42)).toBeNull();
  });

  it('renders an instant in a device timezone (invalid/empty zone → UTC)', () => {
    const t = new Date('2026-12-16T15:49:12.900Z');
    expect(wallTimeInZone(t, 'Africa/Nairobi')).toBe('2026-12-16 18:49:12');
    expect(isoInZone(t, 'Africa/Nairobi')).toBe('2026-12-16T18:49:12+03:00');
    expect(wallTimeInZone(t, 'Not/AZone')).toBe('2026-12-16 15:49:12');
    expect(isoInZone(t, null)).toBe('2026-12-16T15:49:12+00:00');
    expect(isoInZone(new Date('2026-12-16T15:49:12Z'), 'America/St_Johns')).toBe(
      '2026-12-16T12:19:12-03:30',
    );
  });

  it('rebuilds the terminal offset from the stored wall time and instant', () => {
    // Wall time read back through the UTC pool: its UTC fields are the wall time.
    const wall = new Date('2026-12-16T18:06:04Z');
    const instant = new Date('2026-12-16T15:06:04Z');
    expect(isoFromWallAndInstant(wall, instant)).toBe('2026-12-16T18:06:04+03:00');
  });

  it('displays a stored wall time without any server-timezone shift', () => {
    expect(formatWallTime(new Date('2026-12-16T18:06:04Z'))).toBe('12/16/2026, 6:06:04 PM');
    expect(formatWallTime('2026-12-16 18:06:04')).toBe('12/16/2026, 6:06:04 PM');
    expect(formatWallTime(null)).toBe('');
  });
});

describe('checkTerminalZone', () => {
  const NOW = new Date('2026-12-17T05:00:00Z');

  it('agrees when the zone matches the terminal clock (a few minutes off is fine)', () => {
    const r = checkTerminalZone('2026-12-17 08:04:10', 'Africa/Addis_Ababa', NOW)!;
    expect(r).toMatchObject({
      terminalOffset: '+03:00',
      configuredOffset: '+03:00',
      matches: true,
    });
    expect(r.suggestions).toEqual([]);
  });

  it('suggests zones with the terminal offset, same region first', () => {
    const r = checkTerminalZone('2026-12-17 08:00:00', 'Africa/Lagos', NOW)!;
    expect(r).toMatchObject({
      terminalOffset: '+03:00',
      configuredOffset: '+01:00',
      matches: false,
    });
    expect(r.suggestions[0]).toBe('Africa/Addis_Ababa');
    expect(r.suggestions.length).toBeGreaterThan(1);
    expect(r.suggestions.every((z) => z.startsWith('Africa/'))).toBe(true);
  });

  it('a terminal on UTC with a zone set elsewhere suggests UTC first', () => {
    const r = checkTerminalZone('2026-12-17 05:00:30', 'Europe/Berlin', NOW)!;
    expect(r).toMatchObject({ terminalOffset: '+00:00', matches: false });
    expect(r.suggestions[0]).toBe('UTC');
  });

  it('follows daylight saving of the configured zone at that moment', () => {
    const summer = new Date('2026-07-01T13:00:00Z');
    expect(checkTerminalZone('2026-07-01 09:00:00', 'America/New_York', summer)!.matches).toBe(
      true,
    );
    expect(checkTerminalZone('2026-07-01 08:00:00', 'America/New_York', summer)!.matches).toBe(
      false,
    );
  });

  it('a clock far off (unset date) gives no offset and no suggestion', () => {
    const r = checkTerminalZone('2000-01-02 00:00:00', 'UTC', NOW)!;
    expect(r).toMatchObject({ terminalOffset: null, matches: false, suggestions: [] });
  });

  it('an invalid zone is checked as UTC; a malformed reading is null', () => {
    expect(checkTerminalZone('2026-12-17 05:00:00', 'Not/AZone', NOW)!).toMatchObject({
      configuredZone: 'UTC',
      matches: true,
    });
    expect(checkTerminalZone('garbage', 'UTC', NOW)).toBeNull();
  });
});
