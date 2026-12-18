import { z } from 'zod';

/**
 * Validation for device create/update bodies (SEC-8, tenant-write tier). Matched to
 * the service: `deviceCode`, `name`, `vendor` are required on create (the service
 * reads them directly / `vendor.toUpperCase()` crashes if missing); everything else
 * is optional. Lenient where the service is lenient; unknown keys are stripped.
 */
// Case-insensitive vendor — the service uppercases it anyway. Rejects typo'd vendors.
const vendor = z
  .string()
  .trim()
  .min(1, 'vendor is required')
  .transform((v) => v.toUpperCase())
  .pipe(z.enum(['HIKVISION', 'ZKTECO', 'SUPREMA', 'DAHUA', 'ANVIZ']));

const connectionMode = z.enum(['PUSH', 'PULL', 'HYBRID', 'REALTIME']);
const port = z.coerce.number().int().min(0).max(65535);
const organizationId = z.union([z.number(), z.string()]);

// IANA zone the terminal's clock is set to (e.g. Africa/Addis_Ababa). Needed for
// vendors whose punches carry only the terminal's wall time (ZKTeco ADMS).
const timezone = z
  .string()
  .trim()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'timezone must be an IANA timezone such as Africa/Addis_Ababa');

// As printed on the terminal (System Info). Empty clears it.
const serialNumber = z
  .string()
  .trim()
  .max(64)
  .regex(/^[A-Za-z0-9_-]*$/, 'serial number may contain only letters, digits, - and _');

const optionalFields = {
  model: z.string().optional(),
  host: z.string().optional(),
  port: port.optional(),
  protocol: z.string().optional(),
  connectionMode: connectionMode.optional(),
  username: z.string().optional(),
  // NOTE: do not coerce boolean — z.coerce.boolean('false') is truthy.
  useHttps: z.boolean().optional(),
  organizationId: organizationId.optional(),
  timezone: timezone.optional(),
  serialNumber: serialNumber.optional(),
  status: z.string().optional(),
  password: z.string().optional(),
};

export const CreateDeviceSchema = z.object({
  deviceCode: z.string().trim().min(1, 'deviceCode is required').max(255),
  name: z.string().trim().min(1, 'name is required').max(255),
  vendor,
  ...optionalFields,
});

export const UpdateDeviceSchema = z.object({
  deviceCode: z.string().trim().min(1).max(255).optional(),
  name: z.string().trim().min(1).max(255).optional(),
  vendor: vendor.optional(),
  ...optionalFields,
});

/** `POST /devices/probe` — connectivity test; all fields optional (no persisted row). */
export const ProbeDeviceSchema = z.object({
  deviceCode: z.string().optional(),
  name: z.string().optional(),
  vendor: vendor.optional(),
  ...optionalFields,
});
