import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyPluginAsync, FastifyReply } from "fastify";

/**
 * Serves the React SPA (built by Vite from ./web into ./public/assets).
 *
 * The HTML shell lives in code rather than on disk, so the function never has to
 * read files at runtime (on Vercel, `public/**` is served by the CDN and isn't
 * guaranteed to be inside the function bundle). The asset URLs carry the commit
 * SHA, so every deploy busts browser caches.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const spaRoutes: FastifyPluginAsync = async (app) => {
  const v = encodeURIComponent(app.config.VERCEL_GIT_COMMIT_SHA.slice(0, 12));
  const shell = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Shortly</title>
    <meta name="description" content="Fast link shortener with live analytics." />
    <link rel="stylesheet" href="/assets/app.css?v=${v}" />
    <script type="module" src="/assets/app.js?v=${v}"></script>
  </head>
  <body>
    <div id="root"></div>
    <noscript>Shortly needs JavaScript. The API works without it: POST /api/links.</noscript>
  </body>
</html>`;

  // Locally (and anywhere that isn't Vercel's CDN) serve the built assets ourselves.
  // Loaded lazily and never on Vercel: there the CDN serves public/**, and the
  // plugin's ESM-only dependency can't be require()d by Vercel's function loader.
  const assetsDir = path.join(process.cwd(), "public", "assets");
  if (!process.env.VERCEL && existsSync(assetsDir)) {
    const { default: fastifyStatic } = await import("@fastify/static");
    await app.register(fastifyStatic, {
      root: assetsDir,
      prefix: "/assets/",
      maxAge: "1y",
      immutable: true,
    });
  }

  const sendShell = (_req: unknown, reply: FastifyReply) =>
    reply
      .type("text/html; charset=utf-8")
      .header("Cache-Control", "no-cache")
      .header("Content-Security-Policy", CSP)
      .header("X-Content-Type-Options", "nosniff")
      .send(shell);

  app.get("/", sendShell);
  app.get("/admin", sendShell);
  app.get("/admin/*", sendShell);
};
