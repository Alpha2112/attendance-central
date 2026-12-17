import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import qrcode from 'qrcode-generator';
import { QrCode } from '../components/qr-code';

const URI =
  // A long realistic account + a full 160-bit secret (32 base32 chars).
  'otpauth://totp/Techive%20Attendance%3Aplatform.superadmin%40techive.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Techive+Attendance';

describe('QrCode', () => {
  it('encodes a full otpauth URI at error-correction M in a phone-friendly size', () => {
    const qr = qrcode(0, 'M');
    qr.addData(URI, 'Byte');
    qr.make();
    // Version 8 or lower (≤ 49 modules) scans easily from a laptop screen.
    expect(qr.getModuleCount()).toBeLessThanOrEqual(49);
    // Finder pattern: the top-left 7×7 square has a dark border and a light ring.
    for (let i = 0; i < 7; i++) {
      expect(qr.isDark(0, i)).toBe(true);
      expect(qr.isDark(i, 0)).toBe(true);
    }
    expect(qr.isDark(1, 1)).toBe(false);
    expect(qr.isDark(3, 3)).toBe(true);
  });

  it('renders an accessible SVG with a white quiet zone and no injected HTML', () => {
    const html = renderToStaticMarkup(React.createElement(QrCode, { value: URI, label: 'Setup' }));
    expect(html).toMatch(/^<svg role="img" aria-label="Setup"/);
    expect(html).toContain('fill="#ffffff"');
    expect(html).toMatch(/<path d="M4 4h1v1h-1z/); // first dark module after the 4-module quiet zone
    expect(html).not.toContain('<script');
  });
});
