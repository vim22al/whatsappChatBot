import { z } from 'zod';
import { HttpError } from '../auth/guard.js';

/** Validate a request body / params with zod; a failure becomes a 400 with field messages. */
export function parseBody<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = details[0];
    throw new HttpError(400, first ? `${first.path ? `${first.path}: ` : ''}${first.message}` : 'Invalid request', details);
  }
  return result.data;
}

export const IdParams = z.object({ id: z.string().min(1).max(100) });
