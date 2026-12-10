# AVP WhatsApp Bot

Self-hosted, multi-client WhatsApp chatbot platform by **AVP Tech Solution**.
It receives Evolution API webhooks, answers with a fixed menu or AI (Gemini, OpenAI, Claude, Grok or any OpenAI-compatible API, chosen per client in the dashboard), and hands over to a human when asked.
First client: **Humara Doctor** (replaces the n8n workflow `Humara Doctor - WhatsApp Chatbot`).

> Status: **milestone 4** — bot engine (webhook, filters, menu, AI, Docker), dashboard (login, clients with their own AI provider and key, bot settings, test chat), the team tools (live inbox with manual replies, contacts with CSV export, stats), and production on the VPS through Coolify with daily database backups. Next: switch the `vimal test` webhook from n8n to this app (milestone 5).

## Architecture

```
 WhatsApp user                                          Admin / agent (browser)
      │                                                 │
      ▼                                                 │ dashboard (React SPA)
 Evolution API v2 (evo.avptechsolution.com)             │ + /api/* with session cookie
 one instance per client                                │
      │ POST /webhook/evolution/:slug/:secret           │
      │ (MESSAGES_UPSERT only)                          │
      ▼                                                 ▼
 ┌───────────────────────── AVP WhatsApp Bot (Fastify, Node 22) ─────────────────────────┐
 │ webhook route ──► 200 at once, 404 on wrong secret      auth · clients · bot settings │
 │      │                                                   test chat (same reply logic) │
 │      │                                          inbox · contacts · stats · live (SSE) │
 │      ▼                                                                                │
 │ parse + filters (groups, status, newsletters, reactions, @lid → phone JID)            │
 │      │                                                                                │
 │      ▼                                                                                │
 │ per-contact queue (1 at a time, in order) ─► dedup by message id (DB unique)          │
 │      │                                                                                │
 │      ├─ fromMe (staff on phone) ─► store as agent msg, pause bot 30 min               │
 │      └─ customer ─► paused/off? ─► greeting? ─► menu number? ─► handoff? ─► AI        │
 │                                                                     │                 │
 │ dashboard reply (agent, pauses bot 30 min) ────────────────────────►┤                 │
 │                                                                     ▼                 │
 │ sender: typing 1.5 s ─► 3 s gap per contact ─► per-instance rate limit ─► sendText    │
 │         (retry 3× on 5xx/network, never on 4xx; every outgoing message stored)        │
 └────────────────────┬───────────────────────────────────────────────┬──────────────────┘
                      ▼                                               ▼
              PostgreSQL 16 (Prisma)                  the client's AI provider (Gemini, OpenAI,
                                                        Claude, Grok or OpenAI-compatible)
```

Code map (`apps/server/src`):

| File | What it does |
| --- | --- |
| `routes/webhook.ts` | Webhook endpoint, secret check, immediate 200 |
| `bot/extract.ts` | Event filter, chat filters, `@lid` handling, text extraction |
| `bot/text.ts` | Normaliser + greeting / menu / handoff matchers (port of the n8n Code node) |
| `bot/engine.ts` | Reply order (paused → greeting → menu → call-back details → handoff → AI), welcome menu rendering; an AI answer of `[[CALLBACK]]` counts as a handoff keyword |
| `bot/callback.ts` | Call-back requests: reads name, hospital / company and problem from the customer's answer with the client's AI |
| `bot/callback-sweeper.ts` | Once a minute, saves call-back requests whose details never came (after 30 minutes) |
| `bot/prompt.ts` | System prompt = global safety rules + client prompt + knowledge base |
| `bot/ai.ts` | AI request shape, providers and default models, history clean-up, WhatsApp formatting |
| `bot/providers/*` | One adapter per provider: Gemini and Claude through their official SDKs, OpenAI, Grok and others through `/chat/completions`. 20 s timeout, last 10 messages |
| `bot/processor.ts` | Queues, rate limits, pause/takeover, handoff, sending, storing |
| `evolution/client.ts` | Evolution API calls with retries (sendText, sendPresence, connectionState, webhook/set) |
| `crm/perfex.ts` | Perfex CRM REST API module: search leads by phone, create a lead, connection test (never retried) |
| `crm/leads.ts` | Call request → Perfex lead: one lead per phone number, lead text with the recent chat, outcome kept on the contact |
| `lib/crypto.ts` | AES-256-GCM for stored secrets |
| `auth/*` | Passwords (argon2id), sessions (httpOnly cookie, only a hash in the DB), role checks |
| `routes/auth.ts` | Login (rate limited), logout, current user |
| `routes/clients.ts` | Clients (incl. AI settings), Test connection, Test AI, Set webhook, bot settings, test chat |
| `routes/inbox.ts` | Inbox: chat list with filters and search, messages, manual reply, pause / resume, tags, notes |
| `routes/events.ts` | Live updates for the dashboard (Server-Sent Events) |
| `routes/contacts.ts` | Contacts table and CSV export |
| `routes/stats.ts` | Stats per day in the app time zone |
| `bot/test-chat.ts` | Runs the WhatsApp reply logic on draft settings, without sending or storing |
| `routes/web.ts` | Serves the dashboard (`apps/web` build) with SPA fallback |
| `scripts/create-admin.ts` | Creates a user or resets a password (asks for it, never on the command line) |

Dashboard (`apps/web`): React + Vite + Tailwind + shadcn/ui. In production the server serves its build; there is no separate web server.

## Run locally

Requirements: Node.js 22+, pnpm 9 (`corepack enable`), Docker Desktop.

```powershell
pnpm install
copy .env.example .env        # then fill POSTGRES_PASSWORD, DATABASE_URL, APP_ENCRYPTION_KEY
```

**Option A: everything in Docker**

```powershell
docker compose up -d --build
docker compose logs -f app
```

Migrations and the Humara Doctor seed run automatically on start. The app listens on http://localhost:3000.
Create the first login (it asks for the password):

```powershell
docker compose exec app node dist/scripts/create-admin.js
```

**Option B: database in Docker, app with hot reload**

```powershell
docker compose up -d db
pnpm --filter server db:deploy
pnpm db:seed
pnpm create-admin
pnpm dev
```

`pnpm dev` starts the API on http://localhost:3000 and the dashboard with hot reload on http://localhost:5173 (it forwards `/api` to port 3000).
To try the production build locally: `pnpm build`, then `pnpm --filter server dev` and open http://localhost:3000.

### Try it without WhatsApp

Set `EVOLUTION_DRY_RUN=true` in `.env`: replies are logged and stored, never sent.

```powershell
pnpm simulate                     # all scenarios, shows what the bot replied
pnpm simulate -- --list           # list scenarios
pnpm simulate -- --only ai --text "Appointment kaise book karein?"
```

A client without an AI key gets the fallback reply for AI questions (that is also a scenario worth testing).

### Tests

```powershell
pnpm test
pnpm typecheck
```

Covered: menu matcher, text extraction, filters, `@lid` handling, reply order, dedup, fromMe takeover, handoff, AI fallback, one AI retry when the provider is busy, Evolution retries, webhook route, encryption, and the API against a real Postgres (PGlite, in memory): login, rate limit, sessions, roles, clients, Test connection / Set webhook, bot settings, test chat, dashboard files, inbox (filters, search, paging, client isolation), manual replies (queue, pause, failures, refusals), pause / resume, tags, notes, contacts, CSV export, stats and live updates, and CRM leads (Perfex API answers, settings validation, call request → lead, no duplicates, Save in CRM, errors kept on the chat), and call-back details (question, answer read into details, lead with company and problem, call requests only the AI recognises, details sent with the request saved at once, unanswered requests saved by the sweep, test chat).

## Dashboard

| Role | Can do |
| --- | --- |
| `superadmin` | Everything: all clients, connection settings, Set webhook, and the inbox, contacts, stats and bot settings of every client (a client picker appears with 2+ clients) |
| `client_admin` | Their own client: inbox, contacts (CSV export), stats, bot settings and test chat (not the Evolution URL / key) |
| `agent` | Their own client's inbox only: read chats, reply, pause / resume the bot, tags, notes |

Users are created from the command line only (`pnpm create-admin`, or the Docker command above). Running it again with the same email resets the password and logs that user out everywhere.

### Add a client

1. **Clients → New client**: name, slug (goes into the webhook URL, cannot change later), Evolution URL (`https://evo.avptechsolution.com`, without `/manager`), instance name exactly as in the Evolution manager, API key, optional admin WhatsApp number for handoff alerts. Tick **Healthcare client** for medical businesses.
2. **Test connection** must show `state: open`. `close` / `connecting` = scan the QR code in the Evolution manager first.
3. **AI** section on the same page: provider, model and API key (see "AI providers" below). **Save changes**, then **Test AI**.
4. **Bot settings**: welcome menu, menu items, keywords, replies, AI instructions, knowledge base. Try it in **Test chat** (it uses the unsaved text, nothing goes to WhatsApp), then **Save changes**.
5. **Set webhook** (asks to confirm): points the instance's webhook to this app with `MESSAGES_UPSERT` only. This replaces the instance's current webhook (for example n8n). Not available while `EVOLUTION_DRY_RUN=true`.

### AI providers

Every client answers free questions with its own provider and key, set by a superadmin in **Clients → the client → AI**. The key is stored encrypted (like the Evolution key) and never shown again; leave the field blank to keep it. **Test AI** sends one tiny request with the saved settings and shows the answer or the provider's error.

| Provider | Default model | Notes |
| --- | --- | --- |
| Google Gemini | `gemini-3.5-flash-lite` | Key from Google AI Studio. `gemini-3.8-flash` timed out (504 DEADLINE_EXCEEDED) in tests on 2026-12-06 |
| OpenAI | `gpt-6-luna` | Reasoning models (GPT-5 and later, o-series) get low reasoning effort and no temperature |
| Anthropic (Claude) | `claude-haiku-5-5` | Official SDK, low effort, no temperature |
| xAI (Grok) | `grok-4.20-0309-non-reasoning` | `https://api.x.ai/v1` |
| Other (OpenAI-compatible) | type it | Needs a **Base URL**: OpenRouter `https://openrouter.ai/api/v1`, DeepSeek `https://api.deepseek.com/v1`, Groq `https://api.groq.com/openai/v1`, a local Ollama `http://host:11434/v1`… |

Any model the provider offers works: type its exact name. Model names change often; if **Test AI** says the model was not found, check the provider's model list. Switching provider needs that provider's key. Without a key the bot still works (menu, handoff) and AI questions get the fallback reply; the dashboard shows a yellow banner until a key is added.

### CRM leads (Perfex)

When a customer asks for a call (a handoff keyword such as *call me*, *call back*, *call karo*), the bot can save them as a lead in the client's Perfex CRM. It needs the **Perfex CRM REST API module** (Themesic), which answers at `<crm>/api/...`.

1. In Perfex: **Setup > API > API Management** → create a token with the **Leads** permissions *get* and *create*. Note the ids of the lead source (for example a "WhatsApp Bot" source under **Setup > Leads > Sources**), the lead status for new leads, and the staff member who gets the leads.
2. In the dashboard: **Clients → the client → CRM leads**: switch on, CRM address (`https://ai.lyicrm.com`, the `/admin` part is not needed), API token (stored encrypted, never shown again), the three ids. **Save changes**, then **Test CRM**.

**Call-back details** (optional, per client): set a **Call-back question** in **Bot settings → Handoff & replies**. A call request then gets that question first (for example: name, hospital / company, problem); the customer's next message is read by the client's own AI into name, company and problem, and the chat is handed over with the handoff reply. The lead gets those details (name, *Company* = hospital, problem and the answer as written in the description), and the admin alert lists them too. Every call-back request becomes its own lead, even when the number is already in the CRM, so its details are never lost. Greetings and menu numbers sent meanwhile get their normal answer. Without an answer in 30 minutes the request is saved anyway (number and chat, no message to the customer). With the question empty, a call request is handed off at once as below.

A call request is either a **handoff keyword** or one the **AI recognises** in other words ("Sb to clear h call ke liye", "phone pe samjha do"): a global rule tells the AI to answer only `[[CALLBACK]]`, and the bot then treats the message like a keyword (the question, or the handoff). Details sent without being asked ("Vimal, Demo Hospital, 98765 43210, registration karna hai") count as a call request too. When the call request itself already holds two of name, hospital / company and problem, the request is saved at once (handoff reply, admin alert, lead) without asking the question; a phone number the customer writes becomes the lead's phone (the WhatsApp number stays in the description). The marker never reaches the customer, and the test chat shows *The AI recognised a call request*. The same rule forbids the AI to collect names itself or to say it noted the details, because only the bot's own flow saves them.

What happens on a call request without the call-back question: the customer gets the handoff reply first, then the app searches Perfex for the phone number (last 10 digits). If a lead with that number exists, the chat is linked to it; otherwise a lead is created with the WhatsApp name, `+<number>`, the tag *WhatsApp Bot* and a description with what the customer asked and the recent chat. Emoji are left out of the lead (Perfex tables that are not utf8mb4 refuse them). A slow or broken CRM never holds up the reply: the error is kept on the chat. In the inbox, the contact panel shows **Lead #id** (opens it in Perfex) or **Save in CRM** / **Try again**, which also works for customers who asked for a call in other words.

### Inbox

**Inbox** shows every chat of the client, newest first, and updates live (the dot next to the title says *Live*). Filters: **All**, **Needs human** (the customer asked for a person) and **Paused** (the bot is quiet in that chat). Search finds a name, number, tag or message text.

- **Reply**: the text goes out on WhatsApp from the client's number. It uses the same per-contact queue, 3 s gap and per-instance rate limit as the bot, and pauses the bot in that chat for 30 minutes (`HUMAN_TAKEOVER_PAUSE_MINUTES`) so it does not talk over you. You can only reply in a chat where the customer wrote first (no cold messages), and not while the client is disabled.
- **Pause bot** for 30 min / 1 h / 24 h / 7 days, or **Resume bot**. **Mark as handled** clears *Needs human*.
- **Tags** (saved right away, searchable) and **Notes** (only your team sees them; agents can delete only their own).
- Message labels: *Bot · menu / AI / handoff…*, *You (dashboard)* for replies sent here, *Staff (phone)* for replies typed on the client's phone. A failed send is shown in red with the reason.

### Contacts and CSV export

**Contacts** lists everyone who wrote to the number, with tags, message count, first / last message and status. **Export CSV** downloads all contacts (UTF-8 with BOM, so Excel shows Hindi and emoji correctly; dates in `APP_TIMEZONE`). Text that starts with `=`, `+`, `-` or `@` gets a leading `'` so a spreadsheet never runs it as a formula. Every export is written to the audit log.

### Stats

**Stats** for the last 7, 30 or 90 days: customer messages, customers who wrote (and how many were new), bot replies (menu, AI, handoff, fallback), human replies (dashboard and phone), handoffs, AI fallbacks and failed sends, plus a chart per day with a table view. *Right now* shows the chats waiting for a human and the paused chats. Days follow `APP_TIMEZONE`.

### Live updates behind a reverse proxy

The inbox listens on `GET /api/clients/:id/events` (Server-Sent Events, a ping every 25 s). The app sends `X-Accel-Buffering: no`, so Nginx does not buffer it; Traefik and Caddy need nothing. If the badge keeps saying *Offline, retrying*, make sure the proxy does not buffer that path and its read timeout is above 25 s (Nginx: `proxy_buffering off; proxy_read_timeout 1h;`). When the connection comes back, the inbox reloads everything, so nothing is missed while it was offline.

### Update the knowledge base

**Bot settings → Knowledge base**: edit the Markdown, check it in **Preview**, ask a few questions in **Test chat**, then **Save changes**. The next customer message uses it; no restart needed. The AI answers only from this text, so keep prices, timings, links and policies here.

## Production on the VPS (Coolify)

The VPS runs Coolify. Its Traefik (`coolify-proxy`) owns ports 80/443 and gets the Let's Encrypt certificates, so this app does not bring its own proxy and publishes no host ports. The app is a Coolify **application** built from this GitHub repository with `docker-compose.coolify.yml`: the app container plus PostgreSQL 16, which is reachable only inside that application's network. Each container is capped at 512 MB of memory and 3 × 10 MB of logs, so it cannot starve Evolution API or n8n on the same server.

| File | What it is |
| --- | --- |
| `docker-compose.coolify.yml` | What Coolify runs: `app` (built from the `Dockerfile`) and `db` |
| `deploy/backup.sh` | Daily `pg_dump` from root's crontab, keeps 7 days |
| `deploy/restore.sh` | Checks a backup, or restores it into the live database |

### First deploy

1. Coolify → **Projects** → a project → **+ New** → **Public Repository** → `https://github.com/vim22al/whatsappChatBot`, branch `main`.
2. **Build Pack**: `Docker Compose`. Base Directory `/`, Docker Compose Location `/docker-compose.coolify.yml`. **Continue**.
3. Service **app** → **Domains**: `https://bot.avptechsolution.com:3000`. The `:3000` only tells Traefik the container port; people open the plain `https://` address. Leave **db** without a domain.
4. **Environment Variables** (marked required):
   - `POSTGRES_PASSWORD`: `openssl rand -hex 24` (letters and digits only). Used only when the database is first created; changing it later breaks the connection.
   - `APP_ENCRYPTION_KEY`: `openssl rand -base64 32`. **Never change it**, and keep a copy in your password manager: a backup restored on another server needs the same key to read the stored Evolution API keys.
   - Leave `EVOLUTION_DRY_RUN=true` until the webhook switch (milestone 5): until then nothing can be sent to WhatsApp.
5. **Deploy**. The first build takes about 5 minutes. The app log then shows `applying database migrations`, `seeding` and `server listening`.
6. First login: the application's **Terminal** in Coolify, container `app`, or over SSH:
   ```sh
   docker exec -it $(docker ps -q -f label=avp.whatsapp-bot.role=app) node dist/scripts/create-admin.js
   ```
7. Open https://bot.avptechsolution.com, log in, **Clients → Humara Doctor**: add the Evolution API key, then **Test connection**. In the **AI** section pick the provider, paste its API key, **Save changes**, then **Test AI**.

**Updates**: push to `main`, then **Redeploy** in Coolify. Database migrations run on every start.

### Backups

Install once, as root on the VPS:

```sh
mkdir -p /opt/avp-whatsapp-bot /var/backups/avp-whatsapp-bot
for f in backup restore; do curl -fsSL "https://raw.githubusercontent.com/vim22al/whatsappChatBot/main/deploy/$f.sh" -o "/opt/avp-whatsapp-bot/$f.sh"; done
chmod 700 /opt/avp-whatsapp-bot/*.sh
(crontab -l 2>/dev/null; echo '0 21 * * * /opt/avp-whatsapp-bot/backup.sh >> /var/backups/avp-whatsapp-bot/backup.log 2>&1') | crontab -
```

- Every day at 21:00 UTC (02:30 IST) the script writes `/var/backups/avp-whatsapp-bot/whatsapp_bot-YYYYmmdd-HHMMSS.dump` (compressed `pg_dump` custom format), deletes dumps older than 7 days and appends one line to `backup.log`.
- It finds the database by the container label `avp.whatsapp-bot.role=db`, so it keeps working after a Coolify redeploy.
- Back up right now: `/opt/avp-whatsapp-bot/backup.sh`.
- The dumps stay on the same VPS. They do not help if the server itself is lost; copy them elsewhere if you need that (for example `scp root@<vps>:/var/backups/avp-whatsapp-bot/*.dump .`).

### Restore

Check a backup without touching the live data (restores into a scratch database, prints the rows per table, drops it again):

```sh
/opt/avp-whatsapp-bot/restore.sh --check /var/backups/avp-whatsapp-bot/whatsapp_bot-20261206-210000.dump
```

Replace the live data with a backup:

```sh
/opt/avp-whatsapp-bot/restore.sh /var/backups/avp-whatsapp-bot/whatsapp_bot-20261206-210000.dump
```

It asks you to type `restore`, backs up the current data first, stops the app, recreates the database from the dump, starts the app and prints the rows per table. If something fails, the app stays stopped and the message says which dump holds the data from just before.

On a new server: deploy as in "First deploy" with the **same** `APP_ENCRYPTION_KEY`, install the scripts as above, copy the dump to `/var/backups/avp-whatsapp-bot/` and run `restore.sh` with it.

Without the scripts, the same steps by hand:

```sh
DB=$(docker ps -q -f label=avp.whatsapp-bot.role=db); APP=$(docker ps -q -f label=avp.whatsapp-bot.role=app)
docker stop $APP
docker exec $DB sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker exec -i $DB sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error' < whatsapp_bot-....dump
docker start $APP
```

## Environment variables

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | | PostgreSQL URL (Docker compose sets it for the app container) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | yes (Docker) | `bot` / – / `whatsapp_bot` | Database container. Password: letters and digits only |
| `APP_ENCRYPTION_KEY` | yes | | `openssl rand -base64 32`. Encrypts Evolution keys and webhook secrets. Never change it once clients exist |
| `PUBLIC_BASE_URL` | yes | `http://localhost:3000` | Used to build webhook URLs |
| `EVOLUTION_DRY_RUN` | no | `false` (Coolify file: `true`) | `true` = log instead of sending |
| `LOG_LEVEL` | no | `info` | `debug` shows message previews |
| `HUMAN_TAKEOVER_PAUSE_MINUTES` | no | `30` | Pause after staff replies from the phone |
| `HANDOFF_PAUSE_HOURS` | no | `24` | Pause after a customer asks for a human |
| `CONTACT_REPLY_GAP_MS` | no | `3000` | Minimum gap between replies to one contact |
| `INSTANCE_RATE_LIMIT_PER_MINUTE` | no | `30` | Max messages per minute per Evolution instance |
| `TYPING_DELAY_MS` | no | `1500` | "typing…" before each reply |
| `AI_TIMEOUT_MS` / `AI_HISTORY_LIMIT` | no | `20000` / `10` | AI timeout and history length (the AI provider, model and key are set per client in the dashboard) |
| `APP_TIMEZONE` | no | `Asia/Kolkata` | Time zone for stats days and CSV dates (IANA name) |

## Useful scripts

| Command | What it does |
| --- | --- |
| `pnpm webhook-url humara-doctor` | Prints the client's full webhook URL (contains the secret: do not share) |
| `pnpm db:seed` | Creates Humara Doctor if missing (never overwrites) |
| `pnpm --filter server db:migrate` | Create a new migration after a schema change (dev only) |

## Common errors

| Symptom | Cause / fix |
| --- | --- |
| Reply status `failed`, error `401 … wrong Evolution API key` | The stored Evolution key is wrong. The global `AUTHENTICATION_API_KEY` works for every instance; an instance token only for its own instance |
| Error `404 … must not end with /manager` (`Cannot POST /manager/...`) | Evolution URL is the manager UI. Use `https://evo.avptechsolution.com` |
| No replies at all | Webhook not set on the instance, or `MESSAGES_UPSERT` not in its events, or wrong secret in the URL (app log shows `webhook rejected`) |
| Replies are `[dry-run]` in the log | `EVOLUTION_DRY_RUN=true` |
| Every AI answer is the fallback | No AI key saved for that client (yellow banner), a wrong key, no credit, or a retired model name. **Clients → the client → AI → Test AI** shows the provider's error; the `AI error` log line and the message in the inbox show it too |
| Some AI answers are the fallback, with `(tried twice)` in the error | The provider was busy or rate-limited (e.g. Gemini `503 UNAVAILABLE` "high demand", `429`) on both tries: the bot already waits 1.5 s and tries once more within `AI_TIMEOUT_MS`. Usually passes in minutes; if it keeps happening, pick a less busy model or another provider |
| **Test AI** says `504 DEADLINE_EXCEEDED` | The model took longer than `AI_TIMEOUT_MS` (20 s) even to start answering. Pick a faster model, e.g. `gemini-3.5-flash-lite`, save, test again |
| `Evolution API key is not set for this client` | Add the key: **Clients → Edit → API key** |
| Login says "Too many attempts" | 10 wrong tries in 15 minutes for that email. Wait 15 minutes |
| Forgot a password | Run `create-admin` again with the same email |
| Test connection: `state: close` | WhatsApp is logged out on that instance: scan the QR code in the Evolution manager |
| Dashboard shows a blank page after an update | Hard refresh (Ctrl+F5); the server must be restarted after `pnpm build` |
| Inbox badge says *Offline, retrying* | The proxy buffers or cuts the live connection: see "Live updates behind a reverse proxy" |
| Reply box says "This person has not messaged this number" | Replies are allowed only in chats the customer started (anti-ban rule) |
| Dashboard reply shows *Failed* in red | Same causes as a failed bot reply (wrong key, instance logged out); the reason is under the message |
| Coolify deploy stops with `required variable … is missing a value` | Fill that variable in Coolify → Environment Variables, then Deploy again |
| `https://bot.avptechsolution.com` shows `404 page not found` or a certificate warning | The domain is not set on the `app` service, or `:3000` is missing from it. A new certificate can take a minute |
| App log: `password authentication failed` after a change in Coolify | `POSTGRES_PASSWORD` was changed after the database was created. Put the old value back |
| `backup.log`: `expected 1 running database container … found 0` | The application is stopped in Coolify, or it was deployed from a compose file without the `avp.whatsapp-bot.role` labels |

---

## Kaise chalayein (Hinglish)

1. `pnpm install` chalaiye, phir `.env.example` ko `.env` me copy karke password aur `APP_ENCRYPTION_KEY` bhariye.
2. `docker compose up -d --build` — database, migrations aur Humara Doctor ka seed apne aap ho jayega.
3. Pehla login banaiye: `docker compose exec app node dist/scripts/create-admin.js` (password wahi poochega, chat ya command me mat likhiye). Phir http://localhost:3000 kholiye.
4. **Clients** me client ki Evolution API key daaliye, **Test connection** dabaiye (`open` aana chahiye). Usi page ke **AI** section me provider chuniye (Gemini, OpenAI, Claude, Grok ya koi OpenAI-compatible), model aur API key daaliye, **Save changes** ke baad **Test AI** dabaiye. Key encrypted save hoti hai; key na ho to AI wale sawalon par fallback reply jata hai. **Bot settings** me menu, replies aur knowledge base badaliye, **Test chat** me check karke **Save changes** dabaiye.
5. Local test ke liye `.env` me `EVOLUTION_DRY_RUN=true` rakhiye, phir `pnpm simulate` — har scenario ka result (menu, AI, handoff, fromMe pause, duplicate…) dikhega, WhatsApp pe kuch nahi jayega.
6. **CRM leads**: client page par Perfex CRM ka address, API token (Perfex: Setup > API > API Management, Leads "get" + "create" permission) aur lead source / status / staff ki id daaliye, **Save changes** ke baad **Test CRM**. Ab jab customer "call me / call karo" likhega, reply ke baad uska lead CRM me ban jayega (same number ka lead pehle se ho to wahi link hota hai, duplicate nahi banta). Inbox me contact ke paas **Lead #id** link ya **Save in CRM** button dikhega. **Bot settings → Handoff & replies → Call-back question** bharne par bot pehle naam, hospital aur problem poochega; customer ke jawab se ye details lead (Company + description) aur admin alert me jayengi. 30 minute me jawab na aaye to request number ke saath save ho jati hai.
7. **Inbox** me saari chats live dikhti hain. *Needs human* filter me woh customers hain jinhone insaan se baat karni chahi. Reply likhiye to WhatsApp pe client ke number se jayega aur bot us chat me 30 minute chup rahega. **Pause bot / Resume bot**, tags aur notes bhi wahin hain.
8. **Contacts** me sab customers ki list aur **Export CSV**; **Stats** me 7 / 30 / 90 din ke numbers aur chart.
9. Tests: `pnpm test`.
10. Logs: `docker compose logs -f app`. Koi reply nahi aa raha? Upar "Common errors" table dekhiye.

**Server par (Coolify)**

10. Coolify me **+ New → Public Repository** → yeh GitHub repo, branch `main`, Build Pack `Docker Compose`, file `/docker-compose.coolify.yml`. `app` service ka domain `https://bot.avptechsolution.com:3000` rakhiye.
11. Environment Variables me sirf `POSTGRES_PASSWORD` aur `APP_ENCRYPTION_KEY` khud bhariye (AI ki key dashboard me jaati hai, step 4) (commands upar "First deploy" me hain). `APP_ENCRYPTION_KEY` ki copy password manager me rakhiye aur use kabhi mat badaliye. `EVOLUTION_DRY_RUN=true` hi rehne dijiye jab tak webhook n8n se is app par nahi aata. Phir **Deploy**.
12. Pehla login: Coolify ka **Terminal** (container `app`) → `node dist/scripts/create-admin.js`. Update ke liye GitHub par push karke Coolify me **Redeploy** dabaiye.
13. Backup roz raat 2:30 baje (IST) `/var/backups/avp-whatsapp-bot/` me banta hai, 7 din tak rakha jata hai. Abhi turant backup: `/opt/avp-whatsapp-bot/backup.sh`.
14. Backup sahi hai ya nahi, live data chhede bina: `/opt/avp-whatsapp-bot/restore.sh --check <file>`. Asli restore: `/opt/avp-whatsapp-bot/restore.sh <file>` — `restore` type karna padega, pehle abhi ka backup apne aap banta hai.
