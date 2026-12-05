import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/build-app.js";
import { loadConfig, type Config } from "../src/config.js";
import { createDatabase } from "../src/db/client.js";
import { createRedis } from "../src/redis.js";

/**
 * Builds the app against isolated test infrastructure:
 * - Postgres: TEST_DATABASE_URL (CI: real postgres:17) or a fresh in-memory PGlite
 * - Redis:    TEST_REDIS_URL (CI: real redis:7) or the in-memory emulator
 * Each app gets a unique Redis key prefix, so test files can run in parallel.
 */
export async function createTestApp(env: Record<string, string> = {}) {
  const config: Config = loadConfig({
    LOG_LEVEL: "silent",
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? "pglite://memory",
    CRON_SECRET: "test-cron-secret-0123456789",
    RATE_LIMIT_CREATE_PER_MIN: "1000",
    ADMIN_LOGIN_FAILURES_PER_MIN_IP: "1000",
    ...env,
  });
  const { db, close } = await createDatabase(config.DATABASE_URL);
  const redis = await createRedis(process.env.TEST_REDIS_URL, {
    keyPrefix: `test:${randomUUID()}:`,
  });
  const app = buildApp({ config, db, redis });
  app.addHook("onClose", async () => {
    await Promise.allSettled([close(), redis.quit()]);
  });
  await app.ready();
  return app;
}

export async function createLink(
  app: FastifyInstance,
  body: { url?: string; alias?: string; expiresInDays?: number } = {},
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/links",
    payload: { url: "https://example.com/some/long/path", ...body },
  });
  if (res.statusCode !== 201) throw new Error(`create failed: ${res.statusCode} ${res.body}`);
  return res.json<{ code: string; shortUrl: string; manageToken: string }>();
}

export const uniqueAlias = () => `t-${randomUUID().slice(0, 8)}`;
