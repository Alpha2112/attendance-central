import { describe, it, expect } from 'vitest';
import { deviceLabel, describeUserAgent, workspaceLabel } from '../lib/user-agent';

const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE_WIN = `${CHROME_WIN} Edg/131.0.0.0`;
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

describe('deviceLabel', () => {
  it('names common browsers and systems', () => {
    expect(deviceLabel(CHROME_WIN)).toBe('Chrome on Windows');
    expect(deviceLabel(EDGE_WIN)).toBe('Edge on Windows');
    expect(deviceLabel(SAFARI_IPHONE)).toBe('Safari on iOS');
    expect(deviceLabel(FIREFOX_LINUX)).toBe('Firefox on Linux');
    expect(deviceLabel(CHROME_ANDROID)).toBe('Chrome on Android');
    expect(deviceLabel('curl/8.9.1')).toBe('curl');
  });

  it('falls back without showing the raw header', () => {
    expect(deviceLabel(null)).toBe('Unknown browser');
    expect(deviceLabel('<script>x</script>')).toBe('Unknown browser');
  });

  it('flags phones and tablets', () => {
    expect(describeUserAgent(SAFARI_IPHONE).mobile).toBe(true);
    expect(describeUserAgent(CHROME_WIN).mobile).toBe(false);
  });
});

describe('workspaceLabel', () => {
  it('shows the workspace address part', () => {
    expect(workspaceLabel('tenant:acme')).toBe('acme');
    expect(workspaceLabel('admin')).toBe('Admin console');
  });
});
