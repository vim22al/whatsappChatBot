import { buildApp } from './app.js';
import { startCallbackSweeper } from './bot/callback-sweeper.js';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { createDb } from './db.js';
import { createLogger } from './logger.js';
import { findWebDir } from './routes/web.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const db = createDb(config.DATABASE_URL);
  // Fail fast on a wrong DATABASE_URL, and warm the pool so the first webhook answers quickly.
  await db.$queryRaw`SELECT 1`;
  const ctx = createContext(config, db, log);
  const app = await buildApp(ctx, { webDir: findWebDir() });

  if (config.EVOLUTION_DRY_RUN) log.warn('EVOLUTION_DRY_RUN is on: replies are logged, not sent to WhatsApp');

  await app.listen({ host: config.HOST, port: config.PORT });
  const stopSweeper = startCallbackSweeper({
    db,
    processor: ctx.processor,
    log: log.child({ mod: 'callback' }),
    waitMs: ctx.processor.callbackWaitMs,
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    try {
      stopSweeper();
      await app.close(); // stop accepting webhooks
      await Promise.race([ctx.processor.idle(), new Promise((r) => setTimeout(r, 10_000))]);
      await db.$disconnect();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
