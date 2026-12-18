import { z } from 'zod';

/** User write-body validation (SEC-8). Lenient: optional fields, typed when present. */
const email = z.string().trim().toLowerCase().email();
const idArray = z.array(z.coerce.number().int().positive());
const name = z.string().trim().max(255);

export const CreateUserSchema = z.object({
  email: email.optional(),
  fullName: name.optional(),
  password: z.string().min(8).optional(),
  status: z.string().max(32).optional(),
  roleIds: idArray.optional(),
});

export const UpdateUserSchema = z.object({
  email: email.optional(),
  fullName: name.optional(),
  status: z.string().max(32).optional(),
  avatarUrl: z.string().nullable().optional(),
});

export const SetUserStatusSchema = z.object({ active: z.boolean().optional() });
export const ResetUserPasswordSchema = z.object({ newPassword: z.string().min(8).optional() });
export const AssignUserRolesSchema = z.object({ roleIds: idArray.optional() });
