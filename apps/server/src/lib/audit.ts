import type { Logger } from 'pino';
import type { Db } from '../db.js';

/** Write an audit log row. Never throws (an audit failure must not break the action). Never pass secrets in details. */
export async function audit(
  db: Db,
  log: Logger,
  userId: string | null,
  action: string,
  details?: Record<string, unknown>,
): Promise<void> {
  try {
    await db.auditLog.create({ data: { userId, action, details: details as object | undefined } });
  } catch (err) {
    log.error({ err: (err as Error).message, action }, 'audit log write failed');
  }
}
