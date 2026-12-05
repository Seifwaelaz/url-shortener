import type { FastifyInstance } from "fastify";
import { buildApp } from "./build-app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createRedis } from "./redis.js";

/** Wires real config, Postgres and Redis into the app. Shared by local server and Vercel. */
export async function createProductionApp(): Promise<FastifyInstance> {
  const config = loadConfig();
  const { db, close: closeDb } = await createDatabase(config.DATABASE_URL);
  const redis = await createRedis(config.REDIS_URL, { keyPrefix: config.REDIS_KEY_PREFIX });
  const app = buildApp({ config, db, redis });
  app.addHook("onClose", async () => {
    await Promise.allSettled([closeDb(), redis.quit()]);
  });
  return app;
}
