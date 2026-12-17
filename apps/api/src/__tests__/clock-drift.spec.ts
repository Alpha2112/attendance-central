import { describe, it, expect } from 'vitest';
import { assessClock, measureClockOffset } from '../modules/punches/clock-drift.js';

describe('terminal clock check', () => {
  const rx = new Date('2026-12-16T16:06:19Z');

  it('measures how far the terminal clock is ahead (+) or behind (−)', () => {
    expect(measureClockOffset(new Date('2026-12-16T15:06:04Z'), rx)).toBe(-3615);
    expect(measureClockOffset(new Date('2026-12-16T16:06:18Z'), rx)).toBe(-1);
    expect(measureClockOffset(new Date('2026-12-16T17:06:19Z'), rx)).toBe(3600);
  });

  it('ignores replays of old history (not a clock reading)', () => {
    expect(measureClockOffset(new Date('2026-10-01T10:00:00Z'), rx)).toBeNull();
    expect(measureClockOffset(new Date('invalid'), rx)).toBeNull();
  });

  it('a correct clock with normal push latency is IN_SYNC', () => {
    expect(assessClock([-1, -2, 0])).toEqual({ status: 'IN_SYNC', offsetSeconds: 0 });
  });

  it('a 1-hour error (wrong DST / time zone) is WRONG; a few minutes is DRIFTING', () => {
    expect(assessClock([-3615, -3601])).toEqual({ status: 'WRONG', offsetSeconds: -3601 });
    expect(assessClock([300])).toEqual({ status: 'DRIFTING', offsetSeconds: 300 });
  });

  it('a delayed delivery cannot fake a slow clock: the least-delayed sample wins', () => {
    // One punch arrived 20 min late after a network outage; the others were live.
    expect(assessClock([-1200, -1, -2]).status).toBe('IN_SYNC');
  });

  it('is UNKNOWN with no live-push samples', () => {
    expect(assessClock([])).toEqual({ status: 'UNKNOWN', offsetSeconds: null });
    expect(assessClock([null, undefined])).toEqual({ status: 'UNKNOWN', offsetSeconds: null });
  });
});
