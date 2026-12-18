import { describe, it, expect } from 'vitest';
import { collectionModeForVendor } from '../modules/devices/device-collection-mode.js';

describe('collection mode is system-decided from the vendor', () => {
  it('Hikvision → push + backup pull; Suprema → real-time; others → pull', () => {
    expect(collectionModeForVendor('HIKVISION')).toBe('HYBRID');
    expect(collectionModeForVendor('hikvision')).toBe('HYBRID');
    expect(collectionModeForVendor('SUPREMA')).toBe('REALTIME');
    expect(collectionModeForVendor('ZKTECO')).toBe('PUSH');
    expect(collectionModeForVendor(undefined)).toBe('PULL');
  });
});
