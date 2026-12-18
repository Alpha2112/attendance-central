import { describe, it, expect } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUri,
  totpAt,
  totpStep,
  verifyTotp,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
} from '../modules/auth/totp.js';

// RFC 6238 Appendix B test secret (ASCII "12345678901234567890"), SHA-1.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC 6238 SHA-1 test vectors (8 digits)', () => {
    expect(totpAt(RFC_SECRET, totpStep(59_000), 8)).toBe('94287082');
    expect(totpAt(RFC_SECRET, totpStep(1_111_111_109_000), 8)).toBe('07081804');
    expect(totpAt(RFC_SECRET, totpStep(1_234_567_890_000), 8)).toBe('89005924');
    expect(totpAt(RFC_SECRET, totpStep(20_000_000_000_000), 8)).toBe('65353130');
  });

  it('base32 round-trips and secrets are 160-bit', () => {
    const buf = Buffer.from('hello world, totp!');
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(base32Decode(generateTotpSecret())).toHaveLength(20);
  });

  it('accepts the current step and ±1 for clock drift, nothing further', () => {
    const s = generateTotpSecret();
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    expect(verifyTotp(s, totpAt(s, step), null, now)).toBe(step);
    expect(verifyTotp(s, totpAt(s, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(s, totpAt(s, step + 1), null, now)).toBe(step + 1);
    expect(verifyTotp(s, totpAt(s, step - 2), null, now)).toBeNull();
    expect(verifyTotp(s, '12345', null, now)).toBeNull();
    expect(verifyTotp(s, 'abcdef', null, now)).toBeNull();
  });

  it('never accepts a step at or before the last used one (no replay)', () => {
    const s = generateTotpSecret();
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    expect(verifyTotp(s, totpAt(s, step), step, now)).toBeNull();
    expect(verifyTotp(s, totpAt(s, step - 1), step - 1, now)).toBeNull();
    expect(verifyTotp(s, totpAt(s, step + 1), step, now)).toBe(step + 1);
  });

  it('otpauth URI: label + secret + issuer (SHA-1 / 6 digits / 30 s are the app defaults)', () => {
    const uri = otpauthUri('JBSWY3DPEHPK3PXP', 'a@b.io', 'Techive Attendance');
    expect(uri.startsWith('otpauth://totp/Techive%20Attendance%3Aa%40b.io?')).toBe(true);
    const q = new URLSearchParams(uri.split('?')[1]);
    expect(Object.fromEntries(q)).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      issuer: 'Techive Attendance',
    });
    expect(TOTP_DIGITS).toBe(6);
    expect(TOTP_PERIOD_SECONDS).toBe(30);
  });

  it('recovery codes: unique, readable, hashed case/format-insensitively', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes)
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const c = codes[0]!;
    expect(hashRecoveryCode(c.toLowerCase().replace(/-/g, ' '))).toBe(hashRecoveryCode(c));
    expect(hashRecoveryCode(c)).not.toBe(hashRecoveryCode(codes[1]!));
  });
});
