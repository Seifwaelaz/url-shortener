import type { Redis } from "ioredis";

/**
 * Sliding-window-counter rate limiting in a single atomic Lua script.
 *
 * A plain fixed window lets a client send 2× the limit across a window boundary
 * (end of minute 1 + start of minute 2). This estimates the rolling count as
 *   current_window + previous_window × (fraction of previous window still in range)
 * which is accurate enough for abuse protection with O(1) memory per client,
 * unlike a sorted-set log that stores every request.
 */
const SCRIPT = `
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local record = ARGV[4] == '1'  -- '0' = peek: check without counting
local current = math.floor(now / window)
local curKey = KEYS[1] .. ':' .. current
local prevKey = KEYS[1] .. ':' .. (current - 1)
local prev = tonumber(redis.call('GET', prevKey) or '0')
local cur = tonumber(redis.call('GET', curKey) or '0')
local elapsed = (now % window) / window
local estimated = prev * (1 - elapsed) + cur
if estimated >= limit then
  -- time until enough of the previous window has slid out to admit one request
  local retry = window - (now % window)
  if prev > 0 and cur < limit then
    retry = math.ceil(((estimated - limit + 1) / prev) * window)
  end
  return {0, 0, retry}
end
if record then
  redis.call('INCR', curKey)
  redis.call('PEXPIRE', curKey, window * 2)
  return {1, math.floor(limit - estimated - 1), 0}
end
return {1, math.floor(limit - estimated), 0}`;

export type RateLimitResult = { allowed: boolean; remaining: number; retryAfterMs: number };

export class RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly opts: { limit: number; windowMs: number; prefix: string },
  ) {}

  /** Counts one request against `key` and reports whether it's allowed. */
  consume(key: string, now = Date.now()): Promise<RateLimitResult> {
    return this.run(key, now, true);
  }

  /** Reports whether a request would be allowed, without counting it. */
  peek(key: string, now = Date.now()): Promise<RateLimitResult> {
    return this.run(key, now, false);
  }

  private async run(key: string, now: number, record: boolean): Promise<RateLimitResult> {
    const [allowed, remaining, retry] = (await this.redis.eval(
      SCRIPT,
      1,
      `${this.opts.prefix}:${key}`,
      this.opts.limit,
      this.opts.windowMs,
      now,
      record ? "1" : "0",
    )) as [number, number, number];
    return {
      allowed: allowed === 1,
      remaining: Math.max(0, remaining),
      retryAfterMs: retry,
    };
  }

  get limit() {
    return this.opts.limit;
  }
}
