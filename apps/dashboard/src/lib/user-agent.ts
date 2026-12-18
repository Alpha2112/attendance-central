/**
 * A short, human description of a browser's User-Agent string, for the
 * "Your sessions" page ("Chrome on Windows"). Best effort: unknown strings
 * fall back to "Unknown browser" rather than showing the raw header.
 */
export interface DeviceInfo {
  browser: string;
  os: string;
  mobile: boolean;
}

export function describeUserAgent(ua: string | null | undefined): DeviceInfo {
  const s = String(ua ?? '');
  const browser = /Edg(e|A|iOS)?\//.test(s)
    ? 'Edge'
    : /OPR\/|Opera/.test(s)
      ? 'Opera'
      : /SamsungBrowser\//.test(s)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(s)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(s)
            ? 'Chrome'
            : /Safari\//.test(s) && /Version\//.test(s)
              ? 'Safari'
              : /^curl\//i.test(s)
                ? 'curl'
                : /node|undici|axios|python|okhttp/i.test(s)
                  ? 'API client'
                  : 'Unknown browser';
  const os = /Windows/.test(s)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(s)
      ? 'iOS'
      : /Android/.test(s)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(s)
          ? 'macOS'
          : /CrOS/.test(s)
            ? 'ChromeOS'
            : /Linux/.test(s)
              ? 'Linux'
              : '';
  const mobile = /Mobi|iPhone|iPad|Android/.test(s);
  return { browser, os, mobile };
}

export function deviceLabel(ua: string | null | undefined): string {
  const d = describeUserAgent(ua);
  return d.os ? `${d.browser} on ${d.os}` : d.browser;
}

/** "tenant:acme" → "acme"; "admin" → "Admin console". */
export function workspaceLabel(ws: string): string {
  if (ws.startsWith('tenant:')) return ws.slice('tenant:'.length);
  if (ws === 'admin') return 'Admin console';
  return ws;
}
