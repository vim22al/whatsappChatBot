import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Where the built dashboard (apps/web/dist) lives: WEB_DIST_DIR, ./public (Docker) or ../web/dist (repo). */
export function findWebDir(): string | null {
  const candidates = [process.env.WEB_DIST_DIR, resolve(process.cwd(), 'public'), resolve(process.cwd(), '..', 'web', 'dist')];
  return candidates.find((d): d is string => !!d && existsSync(join(d, 'index.html'))) ?? null;
}

/**
 * Serves the dashboard SPA. Unknown GET paths outside /api and /webhook get index.html
 * (client-side routing); everything else gets a JSON 404.
 */
export async function webRoutes(app: FastifyInstance, webDir: string | null): Promise<void> {
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      wildcard: false,
      setHeaders(res, path) {
        // Vite puts a content hash in asset names: cache them for a year. index.html: always revalidate.
        res.header('cache-control', path.includes(join('assets', '')) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  } else {
    app.log.warn('dashboard build not found (apps/web/dist): only the API is served');
  }

  app.setNotFoundHandler((req, reply) => {
    const isApi = req.url.startsWith('/api/') || req.url.startsWith('/webhook/');
    if (webDir && req.method === 'GET' && !isApi) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found' });
  });
}
