/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest';
import { parseTerminalWallTime } from '../modules/punches/terminal-time.js';

describe('parseTerminalWallTime — exact terminal clock reading', () => {
  it('keeps the wall time and the terminal offset exactly as reported', () => {
    expect(parseTerminalWallTime('2026-12-16T18:49:12+04:00')).toEqual({
      wall: '2026-12-16 18:49:12',
      iso: '2026-12-16T18:49:12+04:00',
      offset: '+04:00',
    });
  });

  it('normalises compact and Z offsets, drops fractional seconds', () => {
    expect(parseTerminalWallTime('2026-12-16T18:49:12.345+0300')?.iso).toBe(
      '2026-12-16T18:49:12+03:00',
    );
    expect(parseTerminalWallTime('2026-12-16T15:49:12Z')).toEqual({
      wall: '2026-12-16 15:49:12',
      iso: '2026-12-16T15:49:12+00:00',
      offset: '+00:00',
    });
  });

  it('returns null without an explicit offset or for garbage (caller keeps old behaviour)', () => {
    expect(parseTerminalWallTime('2026-12-16T18:49:12')).toBeNull();
    expect(parseTerminalWallTime('yesterday')).toBeNull();
    expect(parseTerminalWallTime(undefined)).toBeNull();
    expect(parseTerminalWallTime(12345 as any)).toBeNull();
    expect(parseTerminalWallTime('2026-13-45T99:99:99+03:00')).toBeNull();
  });
});

describe('terminalTimeAtOffset — terminal reading from a UTC instant + the terminal’s offset', () => {
  it('GMT+3', async () => {
    const { terminalTimeAtOffset } = await import('../modules/punches/terminal-time.js');
    expect(terminalTimeAtOffset(new Date('2026-12-16T12:00:05.700Z'), 10800)).toEqual({
      wall: '2026-12-16 15:00:05',
      iso: '2026-12-16T15:00:05+03:00',
      offset: '+03:00',
    });
  });
  it('negative and half-hour offsets, across midnight', async () => {
    const { terminalTimeAtOffset } = await import('../modules/punches/terminal-time.js');
    expect(terminalTimeAtOffset(new Date('2026-12-16T02:00:00Z'), -5 * 3600).iso).toBe(
      '2026-12-15T21:00:00-05:00',
    );
    expect(terminalTimeAtOffset(new Date('2026-12-16T20:00:00Z'), 19800).iso).toBe(
      '2026-12-17T01:30:00+05:30',
    );
  });
});
