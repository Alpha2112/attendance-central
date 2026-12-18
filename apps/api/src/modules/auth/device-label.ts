/**
 * "Chrome on Windows" from a User-Agent, for the new-sign-in email. Mirrors the
 * dashboard's lib/user-agent.ts (kept separate: the API and dashboard share no
 * runtime package). Best effort; unknown strings become "an unknown browser".
 */
export function deviceLabel(userAgent: string | null | undefined): string {
  const s = String(userAgent ?? '');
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
              : '';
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
  if (!browser) return os ? `an unknown browser on ${os}` : 'an unknown browser or app';
  return os ? `${browser} on ${os}` : browser;
}
