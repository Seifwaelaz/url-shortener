/** Local entrypoint: a normal long-running server. (On Vercel, api/index.ts is used.) */
import { createProductionApp } from "./bootstrap.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const app = await createProductionApp();

// Graceful shutdown: stop accepting requests, finish in-flight + background work.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: config.PORT, host: config.HOST });
