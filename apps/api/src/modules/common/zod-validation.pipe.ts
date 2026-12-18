import { PipeTransform, BadRequestException } from '@nestjs/common';
import { type ZodType } from 'zod';

/**
 * Validates and narrows a request value against a zod schema at the HTTP boundary
 * (SEC-8). Standardizes untrusted-input validation: a schema failure returns a
 * clean 400 with field-level detail instead of letting unvalidated data reach a
 * service. Use with `zodBody`/`zodQuery` below:
 *
 *   `@Body(zodBody(LoginSchema)) dto: LoginInput`
 *
 * `strip` (zod's default) drops unknown keys; use `.strict()` in the schema to reject
 * them. The pipe never throws anything but BadRequestException on invalid input.
 */
export class ZodValidationPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const details = result.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      throw new BadRequestException(`Validation failed: ${details}`);
    }
    return result.data;
  }
}

/** Build a validation pipe for a request body. */
export const zodBody = <T>(schema: ZodType<T>): ZodValidationPipe<T> =>
  new ZodValidationPipe(schema);

/** Build a validation pipe for query params (alias — same pipe). */
export const zodQuery = <T>(schema: ZodType<T>): ZodValidationPipe<T> =>
  new ZodValidationPipe(schema);
