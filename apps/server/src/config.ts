import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /** 127.0.0.1 for local runs; the Docker image sets 0.0.0.0 */
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Public HTTPS base URL of this app, used to build webhook URLs (no trailing slash). */
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** 32 random bytes, base64 encoded: `openssl rand -base64 32` */
  APP_ENCRYPTION_KEY: z.string().min(1, 'APP_ENCRYPTION_KEY is required'),
  GEMINI_API_KEY: z.string().optional().default(''),
  /** Time zone for stats days and CSV dates (IANA name). */
  APP_TIMEZONE: z
    .string()
    .default('Asia/Kolkata')
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone, use an IANA name like Asia/Kolkata'),

  /** Log outgoing WhatsApp messages instead of calling Evolution (local testing). */
  EVOLUTION_DRY_RUN: bool,

  // Bot behaviour (defaults match the spec)
  HUMAN_TAKEOVER_PAUSE_MINUTES: z.coerce.number().int().positive().default(30),
  HANDOFF_PAUSE_HOURS: z.coerce.number().int().positive().default(24),
  CONTACT_REPLY_GAP_MS: z.coerce.number().int().nonnegative().default(3000),
  INSTANCE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
  TYPING_DELAY_MS: z.coerce.number().int().nonnegative().default(1500),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  AI_HISTORY_LIMIT: z.coerce.number().int().positive().default(10),
  MAX_CONCURRENT_JOBS: z.coerce.number().int().positive().default(10),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return { ...parsed.data, PUBLIC_BASE_URL: parsed.data.PUBLIC_BASE_URL.replace(/\/+$/, '') };
}
