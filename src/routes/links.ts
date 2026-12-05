import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { createHash } from "node:crypto";
import { isValidAlias } from "../lib/codes.js";
import { InvalidUrlError, normalizeDestination } from "../lib/url.js";
import { AliasTakenError } from "../services/links.js";

// Response schemas are an allow-list: anything not declared here is stripped.
const errorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});

const bearer = (header: string | undefined) =>
  header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : undefined;

export const linkRoutes: FastifyPluginAsyncZod = async (app) => {
  const { links, analytics, createLimiter } = app.services;

  const baseUrl = (req: { protocol: string; host: string }) =>
    app.config.PUBLIC_BASE_URL ?? `${req.protocol}://${req.host}`;

  app.post(
    "/",
    {
      schema: {
        body: z.object({
          url: z.string().min(1).max(2048),
          alias: z
            .string()
            .refine(isValidAlias, "Alias must be 3-32 characters (letters, digits, - or _)")
            .optional(),
          expiresInDays: z.number().int().min(1).max(365).optional(),
        }),
        response: {
          201: z.object({
            code: z.string(),
            shortUrl: z.string(),
            url: z.string(),
            expiresAt: z.string().nullable(),
            manageToken: z.string(),
          }),
          400: errorBody,
          409: errorBody,
          429: errorBody,
        },
      },
    },
    async (req, reply) => {
      const limit = await createLimiter.consume(req.ip);
      void reply.header("RateLimit-Limit", createLimiter.limit);
      void reply.header("RateLimit-Remaining", limit.remaining);
      if (!limit.allowed) {
        void reply.header("Retry-After", Math.ceil(limit.retryAfterMs / 1000));
        return reply.status(429).send({
          error: { code: "RATE_LIMITED", message: "Too many links created. Try again soon." },
        });
      }

      const origin = baseUrl(req);
      let url: string;
      try {
        url = normalizeDestination(req.body.url, [new URL(origin).host]);
      } catch (err) {
        if (err instanceof InvalidUrlError) {
          return reply.status(400).send({ error: { code: "INVALID_URL", message: err.message } });
        }
        throw err;
      }

      const expiresAt = req.body.expiresInDays
        ? new Date(Date.now() + req.body.expiresInDays * 86_400_000)
        : null;
      try {
        const { link, manageToken } = await links.create({
          url,
          alias: req.body.alias,
          expiresAt,
          // Salted + truncated: enough to group a creator's links, useless for recovering the IP.
          creatorHash: createHash("sha256")
            .update(`${app.config.IP_HASH_SALT}:${req.ip}`)
            .digest("hex")
            .slice(0, 16),
        });
        return reply.status(201).send({
          code: link.code,
          shortUrl: `${origin}/${link.code}`,
          url: link.url,
          expiresAt: link.expiresAt?.toISOString() ?? null,
          manageToken,
        });
      } catch (err) {
        if (err instanceof AliasTakenError) {
          return reply.status(409).send({ error: { code: "ALIAS_TAKEN", message: err.message } });
        }
        throw err;
      }
    },
  );

  const codeParams = z.object({ code: z.string().min(1).max(64) });
  const unauthorized = {
    error: { code: "UNAUTHORIZED", message: "Missing or invalid manage token" },
  };

  app.get(
    "/:code/stats",
    {
      schema: {
        params: codeParams,
        response: {
          200: z.object({
            code: z.string(),
            url: z.string(),
            createdAt: z.string(),
            expiresAt: z.string().nullable(),
            totalClicks: z.number(),
            daily: z.array(z.object({ day: z.string(), count: z.number() })),
          }),
          401: errorBody,
        },
      },
    },
    async (req, reply) => {
      const link = await links.authorize(req.params.code, bearer(req.headers.authorization));
      if (!link) return reply.status(401).send(unauthorized);
      const stats = await analytics.stats(link.id, link.clickCount);
      return {
        code: link.code,
        url: link.url,
        createdAt: link.createdAt.toISOString(),
        expiresAt: link.expiresAt?.toISOString() ?? null,
        totalClicks: stats.total,
        daily: stats.daily,
      };
    },
  );

  app.delete(
    "/:code",
    { schema: { params: codeParams, response: { 204: z.null(), 401: errorBody } } },
    async (req, reply) => {
      const link = await links.authorize(req.params.code, bearer(req.headers.authorization));
      if (!link) return reply.status(401).send(unauthorized);
      await links.delete(link);
      return reply.status(204).send(null);
    },
  );
};
