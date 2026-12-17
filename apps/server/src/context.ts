import type { Logger } from 'pino';
import { SessionService } from './auth/session.js';
import type { AiReplier } from './bot/ai.js';
import { CALLBACK_WAIT_MS } from './bot/callback.js';
import { BotProcessor } from './bot/processor.js';
import { ProviderReplier } from './bot/providers/index.js';
import { PrismaBotStore } from './bot/store.js';
import type { AppConfig } from './config.js';
import { CrmLeads } from './crm/leads.js';
import { PerfexClient, type CrmApi } from './crm/perfex.js';
import type { Db } from './db.js';
import { DryRunEvolutionClient, EvolutionClient, type EvolutionApi } from './evolution/client.js';
import { EventBus } from './events.js';
import { SecretBox } from './lib/crypto.js';

/** Everything the routes need, wired once at startup. */
export interface AppContext {
  config: AppConfig;
  db: Db;
  log: Logger;
  secrets: SecretBox;
  sessions: SessionService;
  evolution: EvolutionApi;
  ai: AiReplier;
  events: EventBus;
  processor: BotProcessor;
  /** Perfex CRM API (used directly by the "Test CRM" button) */
  crm: CrmApi;
  /** Saves customers as CRM leads (call requests, "Save in CRM" in the inbox) */
  crmLeads: CrmLeads;
}

export function createContext(config: AppConfig, db: Db, log: Logger): AppContext {
  const secrets = new SecretBox(config.APP_ENCRYPTION_KEY);
  const realEvolution = new EvolutionClient(log.child({ mod: 'evolution' }));
  const evolution: EvolutionApi = config.EVOLUTION_DRY_RUN
    ? new DryRunEvolutionClient(log.child({ mod: 'evolution' }), realEvolution)
    : realEvolution;
  // Each client brings its own provider, model and key (set in the dashboard)
  const ai = new ProviderReplier(config.AI_TIMEOUT_MS, { log: log.child({ mod: 'ai' }) });
  const events = new EventBus();
  const store = new PrismaBotStore(db);
  const crm = new PerfexClient();
  const crmLeads = new CrmLeads({ crm, secrets, store, events, log: log.child({ mod: 'crm' }) });
  const processor = new BotProcessor({
    store,
    evolution,
    ai,
    secrets,
    events,
    crmLeads,
    log: log.child({ mod: 'bot' }),
    config: {
      dryRun: config.EVOLUTION_DRY_RUN,
      humanTakeoverPauseMs: config.HUMAN_TAKEOVER_PAUSE_MINUTES * 60_000,
      handoffPauseMs: config.HANDOFF_PAUSE_HOURS * 3_600_000,
      callbackWaitMs: CALLBACK_WAIT_MS,
      contactReplyGapMs: config.CONTACT_REPLY_GAP_MS,
      instanceRateLimitPerMinute: config.INSTANCE_RATE_LIMIT_PER_MINUTE,
      typingDelayMs: config.TYPING_DELAY_MS,
      aiHistoryLimit: config.AI_HISTORY_LIMIT,
      maxConcurrentJobs: config.MAX_CONCURRENT_JOBS,
    },
  });
  const sessions = new SessionService(db, config.PUBLIC_BASE_URL.startsWith('https://'));
  return { config, db, log, secrets, sessions, evolution, ai, events, processor, crm, crmLeads };
}
