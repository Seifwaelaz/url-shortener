import type { Redis } from "ioredis";

export type CachedLink = {
  id: number;
  url: string;
  expiresAt: string | null;
  disabled: boolean;
};

type Logger = { warn: (obj: unknown, msg?: string) => void };

export type CacheResult = { link: CachedLink | null; cache: "HIT" | "MISS" | "BYPASS" };

const KEY_PREFIX = "link:v2:"; // bump the version to invalidate every entry after a format change
const NOT_FOUND = "__nf__";
const POSITIVE_TTL_S = 60 * 60;
const NEGATIVE_TTL_S = 60;

/**
 * Cache-aside lookup for short codes, with:
 * - negative caching: unknown codes are cached briefly, so bots scanning random
 *   codes can't push every request through to Postgres
 * - TTL jitter: entries written together don't all expire at the same moment
 * - single-flight: concurrent misses for the same code share one DB query
 *   (per instance), which prevents a cache stampede on a hot link
 * - graceful degradation: if Redis is down, requests go straight to Postgres
 */
export class LinkCache {
  private readonly inFlight = new Map<string, Promise<CachedLink | null>>();

  constructor(
    private readonly redis: Redis,
    private readonly log: Logger,
    private readonly enabled = true,
  ) {}

  async get(code: string, load: () => Promise<CachedLink | null>): Promise<CacheResult> {
    if (!this.enabled) return { link: await load(), cache: "BYPASS" };

    const cached = await this.safe(() => this.redis.get(KEY_PREFIX + code));
    if (cached === NOT_FOUND) return { link: null, cache: "HIT" };
    if (cached) return { link: JSON.parse(cached) as CachedLink, cache: "HIT" };

    let pending = this.inFlight.get(code);
    if (!pending) {
      pending = load()
        .then(async (link) => {
          await this.write(code, link);
          return link;
        })
        .finally(() => this.inFlight.delete(code));
      this.inFlight.set(code, pending);
    }
    return { link: await pending, cache: "MISS" };
  }

  /** Call after creating or deleting a link so stale (or negative) entries vanish. */
  async invalidate(code: string): Promise<void> {
    if (!this.enabled) return;
    await this.safe(() => this.redis.del(KEY_PREFIX + code));
  }

  private async write(code: string, link: CachedLink | null): Promise<void> {
    const key = KEY_PREFIX + code;
    if (!link) {
      await this.safe(() => this.redis.set(key, NOT_FOUND, "EX", NEGATIVE_TTL_S));
      return;
    }
    let ttl = jitter(POSITIVE_TTL_S);
    if (link.expiresAt) {
      // Never serve a link from cache after it expires.
      const remaining = Math.floor((Date.parse(link.expiresAt) - Date.now()) / 1000);
      if (remaining <= 0) return;
      ttl = Math.min(ttl, remaining);
    }
    await this.safe(() => this.redis.set(key, JSON.stringify(link), "EX", ttl));
  }

  private async safe<T>(op: () => Promise<T>): Promise<T | null> {
    try {
      return await op();
    } catch (err) {
      this.log.warn({ err }, "redis unavailable; bypassing cache");
      return null;
    }
  }
}

/** ±10% random spread. */
export function jitter(seconds: number): number {
  return Math.round(seconds * (0.9 + Math.random() * 0.2));
}
