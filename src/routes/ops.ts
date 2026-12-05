import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const opsRoutes: FastifyPluginAsyncZod = async (app) => {
  /** Health check: used by the deploy smoke test. */
  app.get("/api/health", async (_req, reply) => {
    const check = async (fn: () => Promise<unknown>) => {
      const started = performance.now();
      try {
        await fn();
        return { ok: true, latencyMs: Math.round(performance.now() - started) };
      } catch {
        return { ok: false, latencyMs: null };
      }
    };
    const [db, redis] = await Promise.all([
      check(() => app.deps.db.execute(sql`select 1`)),
      check(() => app.deps.redis.ping()),
    ]);
    // Redis being down degrades performance but not correctness, so only the DB is fatal.
    const status = db.ok ? (redis.ok ? "ok" : "degraded") : "error";
    return reply
      .status(db.ok ? 200 : 503)
      .header("Cache-Control", "no-store")
      .send({ status, db, redis });
  });

  /**
   * Moves buffered click counters from Redis into Postgres. Called by Vercel Cron
   * (which sends `Authorization: Bearer $CRON_SECRET`) and a GitHub Actions schedule.
   */
  app.get("/api/cron/flush", async (req, reply) => {
    const secret = app.config.CRON_SECRET;
    const presented = req.headers.authorization ?? "";
    if (!secret || !safeEqual(presented, `Bearer ${secret}`)) {
      return reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Unauthorized" } });
    }
    const result = await app.services.analytics.flush();
    req.log.info(result, "analytics flushed");
    return result;
  });
};
