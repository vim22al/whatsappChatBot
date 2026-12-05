import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';

export type Role = 'superadmin' | 'client_admin' | 'agent';

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  clientId: string | null;
  sessionId: string;
}

export const SESSION_COOKIE = 'avp_sid';
const SESSION_TTL_MS = 7 * 24 * 3_600_000;
/** Refresh lastUsedAt / expiry at most this often (saves a write per request). */
const TOUCH_EVERY_MS = 10 * 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class SessionService {
  constructor(
    private readonly db: Db,
    private readonly secureCookies: boolean,
  ) {}

  async create(userId: string, meta: { ip?: string; userAgent?: string }): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.session.create({
      data: {
        id: sha256(token),
        userId,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
        ip: meta.ip?.slice(0, 100),
        userAgent: meta.userAgent?.slice(0, 300),
      },
    });
    return token;
  }

  /** Returns the user of a valid session, or null. Expired sessions are deleted. */
  async resolve(token: string | undefined): Promise<AuthUser | null> {
    if (!token || token.length > 200) return null;
    const id = sha256(token);
    const session = await this.db.session.findUnique({ where: { id }, include: { user: true } });
    if (!session) return null;
    const now = Date.now();
    if (session.expiresAt.getTime() <= now || !session.user.isActive) {
      await this.db.session.delete({ where: { id } }).catch(() => undefined);
      return null;
    }
    if (now - session.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
      await this.db.session
        .update({ where: { id }, data: { lastUsedAt: new Date(now), expiresAt: new Date(now + SESSION_TTL_MS) } })
        .catch(() => undefined);
    }
    const { user } = session;
    return { id: user.id, email: user.email, role: user.role, clientId: user.clientId, sessionId: id };
  }

  /** Is this session still valid? (Long-lived streams re-check it.) */
  async isActive(sessionId: string): Promise<boolean> {
    const session = await this.db.session.findUnique({ where: { id: sessionId }, include: { user: { select: { isActive: true } } } });
    return !!session && session.expiresAt.getTime() > Date.now() && session.user.isActive;
  }

  async destroy(sessionId: string): Promise<void> {
    await this.db.session.deleteMany({ where: { id: sessionId } });
  }

  async purgeExpired(): Promise<void> {
    await this.db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  }

  setCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: this.secureCookies,
      sameSite: 'strict',
      path: '/',
      maxAge: SESSION_TTL_MS / 1000,
    });
  }

  clearCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, secure: this.secureCookies, sameSite: 'strict' });
  }

  tokenFrom(req: FastifyRequest): string | undefined {
    return req.cookies[SESSION_COOKIE];
  }
}
