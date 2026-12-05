/**
 * Entrypoint. Vercel detects `src/server.ts` and runs this Fastify app as a function;
 * locally it's a normal long-running server.
 */
import { buildApp } from "./build-app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createRedis } from "./redis.js";

const config = loadConfig();
const { db, close: closeDb } = await createDatabase(config.DATABASE_URL);
const redis = await createRedis(config.REDIS_URL, { keyPrefix: config.REDIS_KEY_PREFIX });

const app = buildApp({ config, db, redis });

app.addHook("onClose", async () => {
  await Promise.allSettled([closeDb(), redis.quit()]);
});

// Graceful shutdown: stop accepting requests, finish in-flight + background work.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: config.PORT, host: config.HOST });
