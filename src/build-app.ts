import fastifyCookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import { BackgroundTasks } from "./lib/background.js";
import { AdminAuthService } from "./services/admin-auth.js";
import { Analytics } from "./services/analytics.js";
import { AuditLog } from "./services/audit.js";
import { EventStream } from "./services/events.js";
import { LinkCache } from "./services/link-cache.js";
import { LinkService } from "./services/links.js";
import { RateLimiter } from "./services/rate-limiter.js";
import { adminRoutes } from "./routes/admin.js";
import { linkRoutes } from "./routes/links.js";
import { opsRoutes } from "./routes/ops.js";
import { redirectRoutes } from "./routes/redirect.js";
import { spaRoutes } from "./routes/spa.js";

export type AppDeps = { config: Config; db: Database; redis: Redis };

export type Services = {
  links: LinkService;
  analytics: Analytics;
  events: EventStream;
  adminAuth: AdminAuthService;
  audit: AuditLog;
  createLimiter: RateLimiter;
  background: BackgroundTasks;
};

declare module "fastify" {
  interface FastifyInstance {
    services: Services;
    config: Config;
    deps: AppDeps;
  }
}

/** Requests not worth showing in the live request log. */
const UNLOGGED = [/^\/api\/admin\/stream/, /^\/api\/health/, /^\/assets\//, /^\/favicon/];

/** Builds the app from injected dependencies, so tests can pass their own DB/Redis. */
export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, db, redis } = deps;
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
    trustProxy: config.TRUST_PROXY,
    routerOptions: { ignoreTrailingSlash: true },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  void app.register(fastifyCookie);

  const cache = new LinkCache(redis, app.log, config.CACHE_ENABLED);
  const services: Services = {
    links: new LinkService(db, cache),
    analytics: new Analytics(db, redis),
    events: new EventStream(redis),
    adminAuth: new AdminAuthService(db),
    audit: new AuditLog(db),
    createLimiter: new RateLimiter(redis, {
      limit: config.RATE_LIMIT_CREATE_PER_MIN,
      windowMs: 60_000,
      prefix: "rl:create",
    }),
    background: new BackgroundTasks(app.log),
  };
  app.decorate("services", services);
  app.decorate("config", config);
  app.decorate("deps", deps);

  // Feed the admin dashboard's live request log (written after the response).
  app.addHook("onResponse", async (req, reply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (UNLOGGED.some((re) => re.test(path))) return;
    const cache = reply.getHeader("x-cache");
    services.background.run(() =>
      services.events.publishRequest({
        method: req.method,
        path,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime * 10) / 10,
        cache: typeof cache === "string" ? cache : null,
        at: Date.now(),
      }),
    );
  });

  // One error shape for every failure: { error: { code, message, details? } }
  app.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: err.validation.map((v) => ({
            path: v.instancePath.replace(/^\//, "").replaceAll("/", "."),
            message: v.message,
          })),
        },
      });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, "unhandled error");
    return reply.status(status).send({
      error: {
        code: status >= 500 ? "INTERNAL_ERROR" : "BAD_REQUEST",
        message: status >= 500 ? "Something went wrong" : (err as Error).message,
      },
    });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } }),
  );

  app.addHook("onClose", async () => {
    await services.background.drain();
  });

  void app.register(spaRoutes);
  void app.register(opsRoutes);
  void app.register(linkRoutes, { prefix: "/api/links" });
  void app.register(adminRoutes, { prefix: "/api/admin" });
  void app.register(redirectRoutes); // last: `/:code` is a catch-all
  return app;
}
