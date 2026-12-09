import type { Logger } from 'pino';
import type { Db } from '../db.js';
import type { BotProcessor } from './processor.js';

const SWEEP_EVERY_MS = 60_000;
const BATCH = 50;

/**
 * Saves the call-back requests whose details never came: every contact that has waited longer than
 * `waitMs` is handed to the processor, which re-checks it in the contact's queue. Returns how many
 * requests were saved.
 */
export async function sweepCallbacks(db: Db, processor: BotProcessor, waitMs: number, now = new Date()): Promise<number> {
  const due = await db.contact.findMany({
    where: { callbackAskedAt: { lte: new Date(now.getTime() - waitMs) } },
    include: { client: { include: { menuItems: true } } },
    orderBy: { callbackAskedAt: 'asc' },
    take: BATCH,
  });
  let saved = 0;
  for (const { client, ...contact } of due) if (await processor.expireCallback(client, contact)) saved++;
  return saved;
}

/** Runs `sweepCallbacks` now and then once a minute. Returns the stop function. */
export function startCallbackSweeper(opts: { db: Db; processor: BotProcessor; log: Logger; waitMs: number }): () => void {
  const { db, processor, log, waitMs } = opts;
  let running = false;

  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      const saved = await sweepCallbacks(db, processor, waitMs);
      if (saved > 0) log.info({ count: saved }, 'unanswered call-back requests saved');
    } catch (err) {
      log.error({ err: (err as Error).message }, 'call-back sweep failed');
    } finally {
      running = false;
    }
  };

  void sweep();
  const timer = setInterval(() => void sweep(), SWEEP_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
