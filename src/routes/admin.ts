import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ADMIN_ROLES } from "../db/schema.js";
import { streamSse, type SseEvent } from "../lib/sse.js";
import { ADMIN_COOKIE, requireAdmin, sameOrigin } from "../plugins/admin-auth.js";
import { ADMIN_SESSION_TTL_MS, EmailTakenError } from "../services/admin-auth.js";
import {
  CLICK_STREAM,
  REQUEST_STREAM,
  type ClickEvent,
  type RequestEvent,
} from "../services/events.js";
import { RateLimiter } from "../services/rate-limiter.js";

const cursor = z.coerce.number().int().positive().optional();
const codeParams = z.object({ code: z.string().min(1).max(64) });

/** Last-Event-ID for the combined stream: "<clickId>|<requestId>". */
const encodeIds = (c: string, r: string) => `${c}|${r}`;
const decodeIds = (v: unknown): [string, string] | null => {
  if (typeof v !== "string") return null;
  const [c, r] = v.split("|");
  const valid = (s?: string) => !!s && /^\d+-\d+$/.test(s);
  return valid(c) && valid(r) ? [c!, r!] : null;
};

export const adminRoutes: FastifyPluginAsyncZod = async (app) => {
  const { adminAuth, audit, links, events, analytics } = app.services;
  const viewer = requireAdmin("viewer");
  const admin = requireAdmin("admin");
  // Only *failed* logins count, per IP and per account: a botnet can't hammer one
  // account and one IP can't spray many accounts, but real admins aren't throttled.
  const ipLimiter = new RateLimiter(app.deps.redis, {
    limit: app.config.ADMIN_LOGIN_FAILURES_PER_MIN_IP,
    windowMs: 60_000,
    prefix: "rl:admin-login-ip",
  });
  const accountLimiter = new RateLimiter(app.deps.redis, {
    limit: 5,
    windowMs: 60_000,
    prefix: "rl:admin-login-account",
  });

  // ---- auth -----------------------------------------------------------------

  app.post(
    "/auth/login",
    { schema: { body: z.object({ email: z.email(), password: z.string().min(1).max(200) }) } },
    async (req, reply) => {
      if (!sameOrigin(req)) {
        return reply
          .status(403)
          .send({ error: { code: "BAD_ORIGIN", message: "Cross-origin request blocked" } });
      }
      const ipKey = req.ip;
      const accountKey = req.body.email.toLowerCase();
      const [byIp, byEmail] = await Promise.all([
        ipLimiter.peek(ipKey),
        accountLimiter.peek(accountKey),
      ]);
      if (!byIp.allowed || !byEmail.allowed) {
        void reply.header(
          "Retry-After",
          Math.ceil(Math.max(byIp.retryAfterMs, byEmail.retryAfterMs) / 1000),
        );
        return reply.status(429).send({
          error: { code: "RATE_LIMITED", message: "Too many attempts. Try again in a minute." },
        });
      }

      const user = await adminAuth.verifyCredentials(req.body.email, req.body.password);
      if (!user) {
        await Promise.all([ipLimiter.consume(ipKey), accountLimiter.consume(accountKey)]);
        return reply
          .status(401)
          .send({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" } });
      }
      const { token, expiresAt } = await adminAuth.createSession(user.id);
      await audit.record(user.id, "admin.login", user.email);
      void reply.setCookie(ADMIN_COOKIE, token, {
        httpOnly: true,
        secure: app.config.COOKIE_SECURE,
        sameSite: "strict",
        path: "/api/admin",
        expires: expiresAt,
        maxAge: ADMIN_SESSION_TTL_MS / 1000,
      });
      return { admin: user };
    },
  );

  app.post("/auth/logout", { preHandler: viewer }, async (req, reply) => {
    const token = req.cookies[ADMIN_COOKIE];
    if (token) await adminAuth.deleteSession(token);
    await audit.record(req.admin!.id, "admin.logout", req.admin!.email);
    void reply.clearCookie(ADMIN_COOKIE, { path: "/api/admin" });
    return reply.status(204).send();
  });

  app.get("/me", { preHandler: viewer }, async (req) => ({ admin: req.admin! }));

  // ---- dashboard ------------------------------------------------------------

  app.get("/overview", { preHandler: viewer }, async () => {
    const [totals, pending, top] = await Promise.all([
      links.totals(),
      analytics.pendingTotal(),
      events.topToday(10),
    ]);
    // Attach destinations to the leaderboard codes.
    const destinations = await Promise.all(top.map((t) => links.findByCode(t.code)));
    return {
      totals: { ...totals, clicks: totals.flushedClicks + pending, pendingClicks: pending },
      topToday: top.map((t, i) => ({ ...t, url: destinations[i]?.url ?? null })),
    };
  });

  /**
   * Live feed. Each event id encodes the position in both streams, so a reconnecting
   * EventSource (sending Last-Event-ID) resumes with no gaps and no duplicates.
   */
  app.get("/stream", { preHandler: viewer }, async (req, reply) => {
    const resume = decodeIds(req.headers["last-event-id"]);
    let [clickId, requestId] = resume ?? [
      await events.lastId(CLICK_STREAM),
      await events.lastId(REQUEST_STREAM),
    ];

    const initial = async (): Promise<SseEvent[]> => {
      if (resume) return poll();
      const [clicks, requests] = await Promise.all([
        events.recent<ClickEvent>(CLICK_STREAM, 50),
        events.recent<RequestEvent>(REQUEST_STREAM, 100),
      ]);
      return [
        {
          id: encodeIds(clickId, requestId),
          event: "snapshot",
          data: { clicks: clicks.map((c) => c.data), requests: requests.map((r) => r.data) },
        },
      ];
    };

    const poll = async (): Promise<SseEvent[]> => {
      const [clicks, requests] = await Promise.all([
        events.after<ClickEvent>(CLICK_STREAM, clickId),
        events.after<RequestEvent>(REQUEST_STREAM, requestId),
      ]);
      const out: SseEvent[] = [];
      for (const c of clicks) {
        clickId = c.id;
        out.push({ id: encodeIds(clickId, requestId), event: "click", data: c.data });
      }
      for (const r of requests) {
        requestId = r.id;
        out.push({ id: encodeIds(clickId, requestId), event: "request", data: r.data });
      }
      return out;
    };

    await streamSse(req, reply, { initial, poll, maxMs: app.config.ADMIN_STREAM_MAX_MS });
  });

  // ---- links ----------------------------------------------------------------

  app.get(
    "/links",
    {
      preHandler: viewer,
      schema: {
        querystring: z.object({
          q: z.string().trim().max(200).optional(),
          status: z.enum(["all", "active", "disabled", "expired"]).default("all"),
          creator: z.string().max(64).optional(),
          cursor,
        }),
      },
    },
    async (req) => {
      const { q, status, creator, cursor: before } = req.query;
      return links.list({ q, status, creator, before });
    },
  );

  for (const [action, disabled] of [
    ["disable", true],
    ["enable", false],
  ] as const) {
    app.post(
      `/links/:code/${action}`,
      { preHandler: admin, schema: { params: codeParams } },
      async (req, reply) => {
        const link = await links.setDisabled(req.params.code, disabled);
        if (!link)
          return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown link" } });
        await audit.record(req.admin!.id, `link.${action}`, link.code, { url: link.url });
        return { code: link.code, disabledAt: link.disabledAt?.toISOString() ?? null };
      },
    );
  }

  app.delete(
    "/links/:code",
    { preHandler: admin, schema: { params: codeParams } },
    async (req, reply) => {
      const link = await links.findByCode(req.params.code);
      if (!link)
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown link" } });
      await links.delete(link);
      await audit.record(req.admin!.id, "link.delete", link.code, { url: link.url });
      return reply.status(204).send();
    },
  );

  app.get("/creators", { preHandler: viewer }, async () => ({ items: await links.topCreators() }));

  // ---- admin accounts -------------------------------------------------------

  app.get("/admins", { preHandler: viewer }, async () => ({ items: await adminAuth.listAdmins() }));

  app.post(
    "/admins",
    {
      preHandler: admin,
      schema: {
        body: z.object({
          email: z.email(),
          name: z.string().trim().min(1).max(100),
          password: z.string().min(12, "Admin passwords must be at least 12 characters").max(200),
          role: z.enum(ADMIN_ROLES),
        }),
      },
    },
    async (req, reply) => {
      try {
        const created = await adminAuth.createAdmin(req.body);
        await audit.record(req.admin!.id, "admin.create", created.email, { role: created.role });
        return reply.status(201).send({ admin: created });
      } catch (err) {
        if (err instanceof EmailTakenError) {
          return reply.status(409).send({ error: { code: "EMAIL_TAKEN", message: err.message } });
        }
        throw err;
      }
    },
  );

  app.patch(
    "/admins/:id",
    {
      preHandler: admin,
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.object({ role: z.enum(ADMIN_ROLES).optional(), disabled: z.boolean().optional() }),
      },
    },
    async (req, reply) => {
      const self = req.params.id === req.admin!.id;
      const demotesOrDisables = req.body.disabled === true || req.body.role === "viewer";
      // Guard rails: nobody can lock themselves out or remove the last admin.
      if (self && demotesOrDisables) {
        return reply.status(400).send({
          error: { code: "SELF_LOCKOUT", message: "You can't demote or disable yourself" },
        });
      }
      if (demotesOrDisables && (await adminAuth.countAdmins()) <= 1) {
        const target = (await adminAuth.listAdmins()).find((a) => a.id === req.params.id);
        if (target?.role === "admin" && !target.disabledAt) {
          return reply
            .status(400)
            .send({ error: { code: "LAST_ADMIN", message: "At least one admin must remain" } });
        }
      }
      const updated = await adminAuth.updateAdmin(req.params.id, req.body);
      if (!updated)
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown admin" } });
      await audit.record(req.admin!.id, "admin.update", updated.email, req.body);
      return { admin: updated };
    },
  );

  app.get(
    "/audit",
    { preHandler: viewer, schema: { querystring: z.object({ cursor }) } },
    async (req) => audit.list({ before: req.query.cursor }),
  );
};
