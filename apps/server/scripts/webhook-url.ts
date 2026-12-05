/**
 * Print the full webhook URL of a client (it contains the secret, so run it yourself, do not share it).
 *   pnpm webhook-url humara-doctor
 */
import { createDb } from '../src/db.js';
import { SecretBox } from '../src/lib/crypto.js';

async function main(): Promise<void> {
  const slug = process.argv[2];
  if (!slug) throw new Error('usage: pnpm webhook-url <client-slug>');
  const { DATABASE_URL, APP_ENCRYPTION_KEY } = process.env;
  if (!DATABASE_URL || !APP_ENCRYPTION_KEY) throw new Error('DATABASE_URL and APP_ENCRYPTION_KEY are required');
  const base = (process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
  const db = createDb(DATABASE_URL);
  try {
    const client = await db.client.findUnique({ where: { slug }, select: { webhookSecretEnc: true } });
    if (!client) throw new Error(`client "${slug}" not found`);
    const secret = new SecretBox(APP_ENCRYPTION_KEY).decrypt(client.webhookSecretEnc);
    console.log(`${base}/webhook/evolution/${encodeURIComponent(slug)}/${secret}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
