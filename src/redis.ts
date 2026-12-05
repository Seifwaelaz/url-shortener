import { Redis } from "ioredis";

/**
 * Connects to Redis at `url`, or, when no URL is given, uses an in-memory Redis
 * emulator (ioredis-mock, which also runs Lua scripts) so local dev and tests need
 * no Redis server. CI runs the same test suite against a real Redis as well.
 *
 * `keyPrefix` namespaces every key (including Lua KEYS), which lets parallel test
 * files share one Redis without seeing each other's data.
 */
export async function createRedis(url?: string, opts: { keyPrefix?: string } = {}): Promise<Redis> {
  if (!url) {
    const { default: RedisMock } = await import("ioredis-mock");
    return new RedisMock({ keyPrefix: opts.keyPrefix ?? "" });
  }
  return new Redis(url, {
    keyPrefix: opts.keyPrefix ?? "",
    // Fail fast instead of queueing forever when Redis is unreachable; callers
    // treat the cache as optional and fall back to Postgres.
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    enableAutoPipelining: true,
  });
}
