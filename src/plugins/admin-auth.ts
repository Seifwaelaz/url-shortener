import type { FastifyReply, FastifyRequest } from "fastify";
import type { AdminRole } from "../db/schema.js";
import type { AdminIdentity } from "../services/admin-auth.js";

export const ADMIN_COOKIE = "admin_session";

declare module "fastify" {
  interface FastifyRequest {
    admin?: AdminIdentity;
  }
}

const unauthorized = { error: { code: "UNAUTHORIZED", message: "Sign in required" } };
const forbidden = { error: { code: "FORBIDDEN", message: "Insufficient permissions" } };

/**
 * preHandler factory guarding admin routes.
 *
 * CSRF: the session cookie is SameSite=Strict, so browsers don't send it on
 * cross-site requests. As a second layer, state-changing requests must carry an
 * Origin header matching our own host. Cookie-authenticated APIs need this; token
 * APIs don't, because browsers never attach tokens automatically.
 */
export function requireAdmin(minRole: AdminRole = "viewer") {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies[ADMIN_COOKIE];
    const admin = token ? await req.server.services.adminAuth.getBySessionToken(token) : null;
    if (!admin) return reply.status(401).send(unauthorized);

    if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) {
      return reply
        .status(403)
        .send({ error: { code: "BAD_ORIGIN", message: "Cross-origin request blocked" } });
    }
    if (minRole === "admin" && admin.role !== "admin") return reply.status(403).send(forbidden);
    req.admin = admin;
  };
}

export function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.host;
  } catch {
    return false;
  }
}
