/** Query + body shapes for the Super-Admin Platform module (Phase 6). */

export interface AnalyticsQuery {
  from?: string; // ISO date (inclusive). Default: 90 days ago.
  to?: string; // ISO date (inclusive). Default: today.
}

export interface UpdateSettingsDto {
  // Partial map of known setting keys to their new JSON values.
  settings: Record<string, unknown>;
}

export interface StartImpersonationDto {
  reason?: string;
}
