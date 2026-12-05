import { describe, expect, it, vi } from "vitest";
import { LinkCache, jitter, type CachedLink } from "../src/services/link-cache.js";
import { createRedis } from "../src/redis.js";
import { createLink, createTestApp } from "./helpers.js";

const silent = { warn: () => {} };
const link: CachedLink = { id: 1, url: "https://example.com", expiresAt: null, disabled: false };

describe("LinkCache", () => {
  it("collapses concurrent misses into one database load (single-flight)", async () => {
    const cache = new LinkCache(await createRedis(undefined, { keyPrefix: "sf:" }), silent);
    const load = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return link;
    });

    const results = await Promise.all(Array.from({ length: 50 }, () => cache.get("hot", load)));
    expect(load).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.link?.url === link.url)).toBe(true);
  });

  it("falls back to the database when Redis is down", async () => {
    const broken = new Proxy(await createRedis(undefined, { keyPrefix: "down:" }), {
      get(target, prop, receiver) {
        if (["get", "set", "del"].includes(String(prop))) {
          return () => Promise.reject(new Error("ECONNREFUSED"));
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const warn = vi.fn();
    const cache = new LinkCache(broken, { warn });

    const result = await cache.get("x", async () => link);
    expect(result.link).toEqual(link);
    expect(warn).toHaveBeenCalled();
  });

  it("never caches a link beyond its expiry", async () => {
    const redis = await createRedis(undefined, { keyPrefix: "exp:" });
    const cache = new LinkCache(redis, silent);
    const soon = { ...link, expiresAt: new Date(Date.now() + 5_000).toISOString() };
    await cache.get("soon", async () => soon);
    const ttl = await redis.ttl("link:v2:soon");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5);
  });

  it("spreads TTLs by ±10%", () => {
    const values = Array.from({ length: 200 }, () => jitter(3600));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(3240);
    expect(Math.max(...values)).toBeLessThanOrEqual(3960);
    expect(new Set(values).size).toBeGreaterThan(10);
  });
});

describe("cache toggle", () => {
  it("bypasses Redis entirely when CACHE_ENABLED=false (used for benchmarks)", async () => {
    const app = await createTestApp({ CACHE_ENABLED: "false" });
    const { code } = await createLink(app);
    expect((await app.inject(`/${code}`)).headers["x-cache"]).toBe("BYPASS");
    expect((await app.inject(`/${code}`)).headers["x-cache"]).toBe("BYPASS");
    await app.close();
  });
});
