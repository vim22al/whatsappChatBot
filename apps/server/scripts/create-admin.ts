/**
 * Create a dashboard user (or reset an existing user's password). Prompts for everything;
 * the password is typed hidden and never passed on the command line.
 *
 *   pnpm create-admin                                         (local)
 *   docker compose exec app node dist/scripts/create-admin.js  (server)
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../src/auth/password.js';
import { createDb } from '../src/db.js';

type Role = 'superadmin' | 'client_admin' | 'agent';

/** Output stream that can be muted while a password is typed. */
class MutableStdout extends Writable {
  muted = false;
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    if (!this.muted) process.stdout.write(chunk);
    cb();
  }
}

const out = new MutableStdout();
const rl = createInterface({ input: process.stdin, output: out, terminal: process.stdin.isTTY });

function ask(question: string): Promise<string> {
  return new Promise((resolve) => rl.question(question, (a) => resolve(a.trim())));
}

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question);
    out.muted = true;
    rl.question('', (answer) => {
      out.muted = false;
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY) throw new Error('Run this in an interactive terminal (it asks for a hidden password).');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = createDb(url);

  try {
    console.log('Create a dashboard user\n');
    const email = (await ask('Email: ')).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That is not a valid email');

    const roleAnswer = (await ask('Role [superadmin / client_admin / agent] (default superadmin): ')) || 'superadmin';
    if (!['superadmin', 'client_admin', 'agent'].includes(roleAnswer)) throw new Error(`Unknown role "${roleAnswer}"`);
    const role = roleAnswer as Role;

    let clientId: string | null = null;
    if (role !== 'superadmin') {
      const clients = await db.client.findMany({ select: { id: true, slug: true, name: true }, orderBy: { name: 'asc' } });
      console.log(`Clients: ${clients.map((c) => c.slug).join(', ') || '(none)'}`);
      const slug = await ask('Client slug: ');
      const client = clients.find((c) => c.slug === slug);
      if (!client) throw new Error(`Client "${slug}" not found`);
      clientId = client.id;
    }

    const existing = await db.user.findUnique({ where: { email } });
    if (existing) {
      const yes = (await ask(`User ${email} already exists. Reset the password and set role "${role}"? [y/N]: `)).toLowerCase();
      if (yes !== 'y' && yes !== 'yes') {
        console.log('Nothing changed.');
        return;
      }
    }

    const password = await askHidden(`Password (min ${MIN_PASSWORD_LENGTH} characters, hidden): `);
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    const again = await askHidden('Repeat password: ');
    if (again !== password) throw new Error('Passwords do not match');

    const passwordHash = await hashPassword(password);
    const user = await db.user.upsert({
      where: { email },
      create: { email, passwordHash, role, clientId },
      update: { passwordHash, role, clientId, isActive: true },
    });
    if (existing) await db.session.deleteMany({ where: { userId: user.id } }); // log out old sessions
    await db.auditLog.create({ data: { userId: null, action: existing ? 'user.password_reset_cli' : 'user.create_cli', details: { email, role } } });
    console.log(`\n${existing ? 'Updated' : 'Created'} ${role} ${email}. You can log in to the dashboard now.`);
  } finally {
    rl.close();
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(`\nError: ${(err as Error).message}`);
  rl.close();
  process.exit(1);
});
