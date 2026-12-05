/**
 * Vercel Function: hands every request to Fastify. The app is built once per
 * function instance (module scope) and reused across requests, so DB and Redis
 * connections are shared instead of reopened per request.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createProductionApp } from "../src/bootstrap.js";

const ready = createProductionApp().then(async (app) => {
  await app.ready();
  return app;
});

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await ready;
  app.server.emit("request", req, res);
}
