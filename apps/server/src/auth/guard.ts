import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser, Role } from './session.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** The logged-in user, or a 401. */
export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'Please log in');
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): AuthUser {
  const user = requireUser(req);
  if (!roles.includes(user.role)) throw new HttpError(403, 'You do not have access to this');
  return user;
}

/**
 * Access to one client's data:
 *  superadmin -> every client; client_admin / agent -> only their own client, and only with an allowed role.
 */
export function requireClientAccess(req: FastifyRequest, clientId: string, roles: Role[]): AuthUser {
  const user = requireUser(req);
  if (user.role === 'superadmin') return user;
  if (!roles.includes(user.role) || user.clientId !== clientId) throw new HttpError(403, 'You do not have access to this client');
  return user;
}

export function sendError(reply: FastifyReply, err: HttpError): FastifyReply {
  return reply.code(err.statusCode).send({ error: err.message, ...(err.details ? { details: err.details } : {}) });
}
