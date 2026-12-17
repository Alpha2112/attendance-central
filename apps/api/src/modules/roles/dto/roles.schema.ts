import { z } from 'zod';

/** Role write-body validation (SEC-8). Lenient: optional fields, typed when present. */
const name = z.string().trim().min(1).max(255);
const idArray = z.array(z.coerce.number().int().positive());

export const CreateRoleSchema = z.object({
  code: z.string().trim().max(64).optional(),
  name: name.optional(),
  description: z.string().nullable().optional(),
  permissionIds: idArray.optional(),
});

export const UpdateRoleSchema = z.object({
  name: name.optional(),
  description: z.string().nullable().optional(),
});

export const SetPermissionsSchema = z.object({
  permissionIds: idArray.optional(),
  /** Required to change a shared role held in more than one workspace. */
  confirmSharedImpact: z.boolean().optional(),
});
