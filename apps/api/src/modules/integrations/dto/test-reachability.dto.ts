import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Body for the pre-save signed test dispatch. Unlike {@link testDispatch}, it
 * does not need a persisted integration — it tests the endpoint/signing typed
 * into the add/edit form before it is saved, and records nothing.
 *
 * When `integrationId` is supplied (edit mode) the request is signed with that
 * integration's real derived key, so a correctly-configured receiver verifies it
 * and answers 2xx — a genuine end-to-end test. Without an id (create mode) the
 * request is signed with a provisional key: it still proves reachability and
 * shows the signed payload, but the receiver cannot verify it until the
 * integration is saved and its signing key registered.
 */
export class TestReachabilityDto {
  @ApiProperty({ example: 'https://hrms.example.com/api/v1/attendance/events' })
  endpointUrl!: string;

  @ApiPropertyOptional({
    example: 'ED25519',
    enum: ['HMAC_SHA256', 'ED25519', 'NONE'],
    description: 'Signing mode to test with. Defaults to HMAC_SHA256.',
  })
  authType?: string;

  @ApiPropertyOptional({
    example: 7,
    description: 'Existing integration id to sign with (edit mode). Omit when creating.',
  })
  integrationId?: number;

  @ApiPropertyOptional({ example: 10000 })
  timeoutMs?: number;
}
