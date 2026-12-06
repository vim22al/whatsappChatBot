/**
 * Post realistic Evolution v2 webhook payloads to a running server and show what the bot did.
 *
 *   pnpm simulate                         # all scenarios against http://localhost:3000
 *   pnpm simulate -- --only greeting,ai   # some scenarios
 *   pnpm simulate -- --only ai --text "Fees kitni hai?"
 *   pnpm simulate -- --list
 *
 * Options: --base <url> --slug <client> --secret <s> (default: read from the DB) --no-db (only HTTP status)
 *          --prefix <10 digits> phone prefix; each scenario adds 2 digits (default: random per run, so
 *          pauses from an earlier run do not affect this one)
 * Run the server with EVOLUTION_DRY_RUN=true unless you really want to send WhatsApp messages.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createDb, type Db } from '../src/db.js';
import { SecretBox } from '../src/lib/crypto.js';

const { values: args } = parseArgs({
  // pnpm forwards a literal "--" (pnpm simulate -- --list): drop it
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    base: { type: 'string', default: process.env.SIMULATE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}` },
    slug: { type: 'string', default: 'humara-doctor' },
    secret: { type: 'string' },
    only: { type: 'string' },
    text: { type: 'string' },
    prefix: { type: 'string', default: `9190${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}` },
    'no-db': { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
  },
});

type Expect = 'reply' | 'none' | '404';

interface Scenario {
  name: string;
  description: string;
  expect: Expect;
  /** Phone number used (separate numbers keep pauses from affecting other scenarios) */
  number: string;
  bodies: () => unknown[];
  path?: (url: string) => string;
}

const id = () => `3EB0${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
const jid = (n: string) => `${n}@s.whatsapp.net`;

function upsert(opts: {
  number: string;
  message: Record<string, unknown>;
  messageType: string;
  fromMe?: boolean;
  remoteJid?: string;
  keyExtra?: Record<string, unknown>;
  msgId?: string;
  event?: string;
  pushName?: string;
}) {
  const remoteJid = opts.remoteJid ?? jid(opts.number);
  return {
    event: opts.event ?? 'messages.upsert',
    instance: 'vimal test',
    data: {
      key: { remoteJid, fromMe: opts.fromMe ?? false, id: opts.msgId ?? id(), ...opts.keyExtra },
      pushName: opts.pushName ?? 'Ramesh (simulated)',
      message: { ...opts.message, messageContextInfo: { deviceListMetadataVersion: 2 } },
      messageType: opts.messageType,
      messageTimestamp: Math.floor(Date.now() / 1000),
      instanceId: 'simulated',
      source: 'android',
    },
    destination: 'http://localhost/webhook/evolution/simulated',
    date_time: new Date().toISOString(),
    sender: '919000000000@s.whatsapp.net',
    server_url: 'https://evo.example.invalid',
    apikey: 'simulated-payload-key-is-ignored',
  };
}

const text = (number: string, t: string, extra: Partial<Parameters<typeof upsert>[0]> = {}) =>
  upsert({ number, message: { conversation: t }, messageType: 'conversation', ...extra });

const n = (suffix: string) => `${args.prefix}${suffix}`;

const SCENARIOS: Scenario[] = [
  { name: 'greeting', description: '"hi" -> welcome menu', expect: 'reply', number: n('01'), bodies: () => [text(n('01'), 'hi')] },
  { name: 'menu-emoji', description: '"1️⃣" -> menu item 1', expect: 'reply', number: n('01'), bodies: () => [text(n('01'), '1️⃣')] },
  { name: 'menu-dot', description: '"2." -> menu item 2', expect: 'reply', number: n('01'), bodies: () => [text(n('01'), '2.')] },
  {
    name: 'ai',
    description: 'free question -> AI (fallback reply if the client has no AI key)',
    expect: 'reply',
    number: n('02'),
    bodies: () => [text(n('02'), args.text ?? 'Live OPD tracking kaise kaam karta hai?')],
  },
  {
    name: 'extended-text',
    description: 'extendedTextMessage (link / quoted reply) -> handled as text',
    expect: 'reply',
    number: n('02'),
    bodies: () => [
      upsert({ number: n('02'), message: { extendedTextMessage: { text: 'menu', contextInfo: {} } }, messageType: 'extendedTextMessage' }),
    ],
  },
  {
    name: 'image-caption',
    description: 'image with caption "3" -> menu item 3',
    expect: 'reply',
    number: n('03'),
    bodies: () => [upsert({ number: n('03'), message: { imageMessage: { caption: '3', mimetype: 'image/jpeg' } }, messageType: 'imageMessage' })],
  },
  {
    name: 'audio',
    description: 'voice note -> "please type your question"',
    expect: 'reply',
    number: n('04'),
    bodies: () => [upsert({ number: n('04'), message: { audioMessage: { seconds: 5, ptt: true } }, messageType: 'audioMessage' })],
  },
  {
    name: 'sticker-after-audio',
    description: 'sticker right after the voice note -> no second notice',
    expect: 'none',
    number: n('04'),
    bodies: () => [upsert({ number: n('04'), message: { stickerMessage: { mimetype: 'image/webp' } }, messageType: 'stickerMessage' })],
  },
  {
    name: 'lid',
    description: '@lid chat with remoteJidAlt -> reply to the phone JID',
    expect: 'reply',
    number: n('05'),
    bodies: () => [text(n('05'), 'hello', { remoteJid: '123456789012345@lid', keyExtra: { remoteJidAlt: jid(n('05')) } })],
  },
  {
    name: 'uppercase-event',
    description: 'event "MESSAGES_UPSERT" is accepted',
    expect: 'reply',
    number: n('06'),
    bodies: () => [text(n('06'), '7', { event: 'MESSAGES_UPSERT' })],
  },
  {
    name: 'duplicate',
    description: 'same message id posted 3 times -> one reply',
    expect: 'reply',
    number: n('07'),
    bodies: () => {
      const msgId = id();
      return [1, 2, 3].map(() => text(n('07'), '4', { msgId }));
    },
  },
  { name: 'group', description: 'group message -> skipped', expect: 'none', number: n('08'), bodies: () => [text(n('08'), 'hi', { remoteJid: '120363012345678901@g.us' })] },
  { name: 'status', description: 'status@broadcast -> skipped', expect: 'none', number: n('08'), bodies: () => [text(n('08'), 'hi', { remoteJid: 'status@broadcast' })] },
  {
    name: 'handoff',
    description: '"mujhe agent se baat karni hai" -> team will contact + Needs human + paused',
    expect: 'reply',
    number: n('09'),
    bodies: () => [text(n('09'), 'mujhe agent se baat karni hai')],
  },
  {
    name: 'after-handoff',
    description: '"hi" from the same customer while paused -> stored, no reply',
    expect: 'none',
    number: n('09'),
    bodies: () => [text(n('09'), 'hi')],
  },
  {
    name: 'from-me',
    description: 'staff replies from the phone (fromMe) -> agent message, bot paused 30 min, no reply',
    expect: 'none',
    number: n('10'),
    bodies: () => [text(n('10'), 'Namaste, main team se bol raha hoon', { fromMe: true, pushName: 'AVP Tech' })],
  },
  {
    name: 'after-from-me',
    description: 'customer answers within 30 min -> stored, no reply',
    expect: 'none',
    number: n('10'),
    bodies: () => [text(n('10'), 'ok thanks')],
  },
  {
    name: 'wrong-secret',
    description: 'wrong secret -> 404',
    expect: '404',
    number: n('11'),
    bodies: () => [text(n('11'), 'hi')],
    path: (url) => url.replace(/[^/]+$/, 'wrong-secret'),
  },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function lookupSecret(db: Db, slug: string): Promise<string> {
  const key = process.env.APP_ENCRYPTION_KEY;
  if (!key) throw new Error('APP_ENCRYPTION_KEY missing (or pass --secret)');
  const client = await db.client.findUnique({ where: { slug }, select: { webhookSecretEnc: true } });
  if (!client) throw new Error(`client "${slug}" not found: run pnpm db:seed`);
  return new SecretBox(key).decrypt(client.webhookSecretEnc);
}

async function botRepliesSince(db: Db, slug: string, number: string, since: Date) {
  return db.message.findMany({
    where: { client: { slug }, contact: { jid: jid(number) }, direction: 'out', createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * 'reply': wait (max 30 s, AI can be slow) until a bot reply is no longer pending.
 * 'none': a reply would show up within typing (1.5 s) + reply gap (3 s), so watch for 5 s.
 * Duplicates would arrive one reply gap later, so 'duplicate' keeps watching a bit longer.
 */
async function waitForReplies(db: Db, s: Scenario, since: Date) {
  const fetchBot = async () => (await botRepliesSince(db, args.slug!, s.number, since)).filter((r) => r.source !== 'agent');
  if (s.expect === 'none') {
    await sleep(5000);
    return fetchBot();
  }
  const deadline = Date.now() + 30_000;
  let replies = await fetchBot();
  while (Date.now() < deadline && !(replies.length > 0 && replies.every((r) => r.status !== 'pending'))) {
    await sleep(500);
    replies = await fetchBot();
  }
  if (s.name === 'duplicate') {
    await sleep(5000);
    replies = await fetchBot();
  }
  return replies;
}

async function main(): Promise<void> {
  if (args.list) {
    for (const s of SCENARIOS) console.log(`${s.name.padEnd(20)} ${s.description}`);
    return;
  }
  const only = args.only?.split(',').map((s) => s.trim());
  const scenarios = only ? SCENARIOS.filter((s) => only.includes(s.name)) : SCENARIOS;
  if (scenarios.length === 0) throw new Error('no scenario matched --only');

  const useDb = !args['no-db'] && !!process.env.DATABASE_URL;
  const db = useDb ? createDb(process.env.DATABASE_URL!) : null;
  try {
    const secret = args.secret ?? (db ? await lookupSecret(db, args.slug!) : undefined);
    if (!secret) throw new Error('pass --secret when running without a database');
    const url = `${args.base!.replace(/\/+$/, '')}/webhook/evolution/${encodeURIComponent(args.slug!)}/${secret}`;
    console.log(`Posting to ${url.replace(secret, '***')}\n`);

    let failures = 0;
    for (const s of scenarios) {
      // Same machine clock as the server: only replies created after this post count.
      const since = new Date();
      const target = s.path ? s.path(url) : url;
      const statuses: number[] = [];
      for (const body of s.bodies()) {
        const res = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        statuses.push(res.status);
      }
      let line = `HTTP ${[...new Set(statuses)].join('/')}`;
      let ok = s.expect === '404' ? statuses.every((x) => x === 404) : statuses.every((x) => x === 200);

      if (db && s.expect !== '404') {
        const botReplies = await waitForReplies(db, s, since);
        if (s.expect === 'reply') {
          ok = ok && botReplies.length === 1;
          const r = botReplies[0];
          line += r
            ? ` -> ${r.source}/${r.kind} [${r.status}] "${(r.text ?? '').replace(/\n/g, ' ').slice(0, 70)}…"${r.error ? ` error: ${r.error.slice(0, 80)}` : ''}`
            : ' -> no reply (expected one)';
          if (botReplies.length > 1) line += ` (got ${botReplies.length} replies!)`;
        } else {
          ok = ok && botReplies.length === 0;
          line += botReplies.length === 0 ? ' -> no reply (as expected)' : ` -> unexpected reply: ${botReplies[0]!.kind}`;
        }
      }
      if (!ok) failures++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.name.padEnd(20)} ${s.description}\n      ${line}`);
    }
    console.log(`\n${scenarios.length - failures}/${scenarios.length} scenarios as expected`);
    if (failures > 0) process.exitCode = 1;
  } finally {
    await db?.$disconnect();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
