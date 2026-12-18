import { ApiProperty } from '@nestjs/swagger';

/** Request to manually resend one or more punch events to a receiver. */
export class RedeliverDto {
  @ApiProperty({ type: [String], description: 'Outbox event ids (punch fingerprints) to resend' })
  eventIds!: string[];

  @ApiProperty({ description: 'Target registered integration (receiver) id' })
  integrationId!: number;
}

// ----------------------------- Response shapes -----------------------------

export interface DeliveryStats {
  totalEvents: number;
  delivered: number;
  failed: number;
  pending: number;
  retrying: number;
  neverDelivered: number;
  manuallyRecovered: number;
}

export type DeliveryStatus = 'DELIVERED' | 'FAILED' | 'RETRYING' | 'PENDING';

export interface DeliveryRecord {
  eventId: string;
  integrationId: number;
  receiverName: string;
  receiverUrl: string;
  receiverStatus: string;
  status: DeliveryStatus;
  manuallyRecovered: boolean;
  attemptCount: number;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastTrigger: string;
  employeeId: string | null;
  employeeName: string | null;
  department: string | null;
  deviceCode: string | null;
  vendor: string | null;
  punchType: string | null;
  punchTime: string | null;
}

export interface DeliveryListResult {
  items: DeliveryRecord[];
  total: number;
  // Keyset cursor for the next page (DB-1): pass back as `cursorId` to fetch older
  // records. Null when there are no more rows. `latest_id` is a unique, monotonic
  // surrogate for "most-recent attempt first", so paging is stable (offset paging
  // over a non-unique timestamp could skip or duplicate rows).
  nextCursor: { id: number } | null;
}

export interface DeliveryAttemptDetail {
  id: number;
  integrationId: number;
  receiverName: string | null;
  attemptNumber: number;
  status: string;
  triggerSource: string;
  actor: string | null;
  httpStatusCode: number | null;
  latencyMs: number | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface DeliveryDetail {
  eventId: string;
  outboxStatus: string | null;
  payload: unknown;
  punch: {
    employeeId: string | null;
    employeeName: string | null;
    department: string | null;
    deviceCode: string | null;
    vendor: string | null;
    punchType: string | null;
    punchTime: string | null;
  } | null;
  attempts: DeliveryAttemptDetail[];
}

export interface RedeliverRowResult {
  eventId: string;
  success: boolean;
  statusCode?: number | null;
  message: string;
}

export interface RedeliverResult {
  summary: { total: number; delivered: number; failed: number };
  durationMs: number;
  results: RedeliverRowResult[];
}
