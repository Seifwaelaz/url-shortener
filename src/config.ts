import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

const schema = z.object({
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Postgres URL, or pglite://memory | pglite://<dir>. Defaults to a local PGlite dir. */
  DATABASE_URL: z.string().default("pglite://.pglite"),
  /** Redis URL. When unset, an in-memory Redis emulator is used (dev/test only). */
  REDIS_URL: z.string().optional(),
  /** Namespaces every Redis key, so several apps can share one (free-tier) Redis database. */
  REDIS_KEY_PREFIX: z.string().default("shortly:"),
  /** Public origin used to build short URLs, e.g. https://sho.rt. Falls back to the request host. */
  PUBLIC_BASE_URL: z.url().optional(),
  /** Shared secret for the scheduled analytics flush. */
  CRON_SECRET: z.string().min(16).optional(),
  CACHE_ENABLED: bool.default(true),
  /** Link creations allowed per client IP per minute. */
  RATE_LIMIT_CREATE_PER_MIN: z.coerce.number().int().positive().default(10),
  /** Failed admin logins allowed per IP per minute (per account it's fixed at 5). */
  ADMIN_LOGIN_FAILURES_PER_MIN_IP: z.coerce.number().int().positive().default(20),
  /** Trust X-Forwarded-For (true behind Vercel / a load balancer). */
  TRUST_PROXY: bool.default(false),
  /** Salt for hashing creator IPs. Rotate it to make old hashes unlinkable. */
  IP_HASH_SALT: z.string().min(8).default("dev-only-salt"),
  /** Close admin SSE streams after this long; the browser reconnects and resumes. */
  ADMIN_STREAM_MAX_MS: z.coerce.number().int().positive().default(240_000),
  /** Mark session cookies Secure (HTTPS only). Defaults to true on Vercel / in production. */
  COOKIE_SECURE: bool.optional(),
  /** Cache-busting version for the SPA bundle. */
  VERCEL_GIT_COMMIT_SHA: z.string().default("dev"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings (e.g. `REDIS_URL=` copied from .env.example) as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  const config = schema.parse(cleaned);
  if (env.VERCEL && (!cleaned.REDIS_URL || !cleaned.DATABASE_URL || !cleaned.IP_HASH_SALT)) {
    throw new Error("DATABASE_URL, REDIS_URL and IP_HASH_SALT must be set on Vercel.");
  }
  config.COOKIE_SECURE ??= Boolean(env.VERCEL) || env.NODE_ENV === "production";
  return config;
}
