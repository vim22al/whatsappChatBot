/**
 * Seeds the first client (Humara Doctor). Idempotent: an existing client is never overwritten,
 * so edits made in the dashboard are kept. Runs on every container start.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '../src/db.js';
import { generateWebhookSecret, SecretBox } from '../src/lib/crypto.js';

const here = dirname(fileURLToPath(import.meta.url));
const seedDir = [join(here, 'seed-data'), join(here, '..', '..', 'prisma', 'seed-data')].find((d) => existsSync(d));

interface MenuSeed {
  welcomeMenu: string;
  greetingKeywords: string[];
  menuItems: { key: string; title: string; reply: string; sortOrder: number }[];
}

const HUMARA_DOCTOR_PROMPT = `You are the official WhatsApp assistant of *Humara Doctor* (humaradoctor.in), a hospital management and Live OPD Tracking platform by LYI - LockYourIdea Tech Pvt. Ltd.

- If something is not covered by the knowledge (pricing, a specific hospital's doctors or timings, account problems), say the team will help and share the demo/enquiry link: https://www.humaradoctor.in/contact-us
- For health problems, advise consulting a doctor: they can book one in the Humara Doctor app.
- If the customer wants to talk to a human, tell them the team will contact them and share the contact link.
- When it helps, remind them they can type *menu* to see options.`;

const HUMARA_DOCTOR_HANDOFF_KEYWORDS = [
  'agent',
  'human',
  'call me',
  'call back',
  'callback',
  'talk to human',
  'talk to agent',
  'real person',
  'customer care',
  'customer support',
  'baat karni hai',
  'baat karna hai',
  'call karo',
  'call kijiye',
  'team se baat',
];

async function main(): Promise<void> {
  if (!seedDir) throw new Error('seed-data folder not found');
  const databaseUrl = process.env.DATABASE_URL;
  const key = process.env.APP_ENCRYPTION_KEY;
  if (!databaseUrl || !key) throw new Error('DATABASE_URL and APP_ENCRYPTION_KEY are required');

  const db = createDb(databaseUrl);
  const secrets = new SecretBox(key);
  try {
    const slug = 'humara-doctor';
    const existing = await db.client.findUnique({ where: { slug }, select: { id: true } });
    if (existing) {
      console.log(`[seed] client "${slug}" already exists, nothing to do`);
      return;
    }
    const menu = JSON.parse(readFileSync(join(seedDir, 'humara-doctor.menu.json'), 'utf8')) as MenuSeed;
    const knowledge = readFileSync(join(seedDir, 'humara-doctor.knowledge.md'), 'utf8');

    await db.client.create({
      data: {
        name: 'Humara Doctor',
        slug,
        evolutionUrl: 'https://evo.avptechsolution.com',
        instanceName: 'vimal test',
        evolutionApiKeyEnc: null, // set in the dashboard
        webhookSecretEnc: secrets.encrypt(generateWebhookSecret()),
        adminPhone: null,
        aiProvider: 'gemini', // provider, model and API key are set in the dashboard
        aiApiKeyEnc: null,
        isHealthcare: true,
        botEnabled: true,
        systemPrompt: HUMARA_DOCTOR_PROMPT,
        knowledgeBase: knowledge,
        welcomeMenu: menu.welcomeMenu,
        greetingKeywords: menu.greetingKeywords,
        handoffKeywords: HUMARA_DOCTOR_HANDOFF_KEYWORDS,
        handoffReply:
          'Dhanyavaad 🙏 Hamari team jald hi aapse sampark karegi.\nTab tak aap enquiry bhi bhej sakte hain: https://www.humaradoctor.in/contact-us',
        nonTextReply:
          'Maaf kijiye, abhi hum sirf text message padh sakte hain. 🙏\nKripya apna sawal type karke bhejein, ya options ke liye *menu* likhein.',
        fallbackReply:
          'Dhanyavaad! 🙏 Hamari team jald hi aapko jawab degi.\nTab tak options dekhne ke liye *menu* likhein.',
        menuItems: { create: menu.menuItems },
      },
    });
    console.log(`[seed] created client "${slug}" (Evolution API key is empty: add it in the dashboard)`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});
