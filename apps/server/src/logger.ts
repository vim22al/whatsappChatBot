import { pino, type Logger } from 'pino';

/**
 * JSON logs (pino). Rules:
 * - never log API keys / tokens (redacted below)
 * - never log full message bodies at info level (use debug)
 * - webhook URLs carry a secret, so request URLs are masked
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { app: 'avp-whatsapp-bot' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'apikey',
        '*.apikey',
        'headers.apikey',
        'req.headers.apikey',
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        'evolutionApiKey',
        '*.evolutionApiKey',
        'password',
        '*.password',
      ],
      censor: '[redacted]',
    },
  });
}

/** /webhook/evolution/<slug>/<secret> -> /webhook/evolution/<slug>/*** */
export function maskUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  return url.replace(/(\/webhook\/evolution\/[^/]+\/)[^/?#]+/, '$1***');
}

/** Short preview of user text for debug logs. */
export function preview(text: string | null | undefined, max = 40): string | undefined {
  if (text == null) return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
