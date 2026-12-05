import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { RateLimiter } from "../src/services/rate-limiter.js";
import { createRedis } from "../src/redis.js";
import { createTestApp } from "./helpers.js";

const limiter = async (limit: number) =>
  new RateLimiter(
    await createRedis(process.env.TEST_REDIS_URL, { keyPrefix: `rl-${randomUUID()}:` }),
    { limit, windowMs: 60_000, prefix: "t" },
  );

describe("RateLimiter (sliding window counter)", () => {
  it("allows up to the limit, then blocks", async () => {
    const rl = await limiter(3);
    const t = 60_000 * 1000; // start of a window
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rl.consume("ip", t + i));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3]!.retryAfterMs).toBeGreaterThan(0);
  });

  it("peeks without counting", async () => {
    const rl = await limiter(1);
    const t = 60_000 * 4000;
    for (let i = 0; i < 5; i++) expect((await rl.peek("ip", t)).allowed).toBe(true);
    expect((await rl.consume("ip", t)).allowed).toBe(true);
    expect((await rl.peek("ip", t)).allowed).toBe(false);
  });

  it("keeps clients independent", async () => {
    const rl = await limiter(1);
    const t = 60_000 * 2000;
    expect((await rl.consume("a", t)).allowed).toBe(true);
    expect((await rl.consume("b", t)).allowed).toBe(true);
    expect((await rl.consume("a", t)).allowed).toBe(false);
  });

  it("does not allow a 2x burst across a window boundary", async () => {
    const rl = await limiter(10);
    const windowStart = 60_000 * 3000;
    // 10 requests at the very end of one window...
    for (let i = 0; i < 10; i++) await rl.consume("ip", windowStart + 59_000);
    // ...a fixed window would allow 10 more right after the boundary. The sliding
    // estimate (10 × 99% of the previous window + current) admits just one.
    let allowed = 0;
    for (let i = 0; i < 10; i++) {
      if ((await rl.consume("ip", windowStart + 60_500)).allowed) allowed++;
    }
    expect(allowed).toBe(1);
    // Once most of the previous window has slid out, requests are admitted again.
    expect((await rl.consume("ip", windowStart + 60_000 + 55_000)).allowed).toBe(true);
  });
});

describe("POST /api/links rate limiting", () => {
  it("returns 429 with rate limit headers", async () => {
    const app = await createTestApp({ RATE_LIMIT_CREATE_PER_MIN: "2" });
    const create = () =>
      app.inject({ method: "POST", url: "/api/links", payload: { url: "https://example.com" } });

    const r1 = await create();
    expect(r1.headers["ratelimit-limit"]).toBe("2");
    expect(r1.headers["ratelimit-remaining"]).toBe("1");
    await create();
    const blocked = await create();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    await app.close();
  });
});
