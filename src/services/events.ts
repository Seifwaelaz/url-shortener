import type { Redis } from "ioredis";

/**
 * Realtime activity feed backed by Redis Streams.
 *
 * Why streams instead of pub/sub: a stream is a durable, capped, ordered log with
 * ids. A dashboard that reconnects (Vercel caps function duration, so SSE
 * connections do drop) resumes from its last id via `Last-Event-ID` and misses
 * nothing. Pub/sub would silently drop everything sent while it was away, and it
 * would need a long-lived subscriber connection per instance.
 */
export const CLICK_STREAM = "events:clicks";
export const REQUEST_STREAM = "events:requests";
const MAX_LEN = 5_000; // approximate cap (MAXLEN ~), so trimming stays O(1)
const LEADERBOARD_TTL_S = 3 * 86_400;

export type ClickEvent = {
  code: string;
  linkId: number;
  cache: string;
  country: string | null;
  referrer: string | null;
  at: number;
};
export type RequestEvent = {
  method: string;
  path: string;
  status: number;
  ms: number;
  cache: string | null;
  at: number;
};
export type StreamEntry<T> = { id: string; data: T };

const leaderboardKey = (day: string) => `top:${day}`;
export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

export class EventStream {
  constructor(private readonly redis: Redis) {}

  async publishClick(e: ClickEvent): Promise<void> {
    const key = leaderboardKey(utcDay(new Date(e.at)));
    await this.redis
      .multi()
      .xadd(CLICK_STREAM, "MAXLEN", "~", MAX_LEN, "*", "d", JSON.stringify(e))
      .zincrby(key, 1, e.code)
      .expire(key, LEADERBOARD_TTL_S)
      .exec();
  }

  async publishRequest(e: RequestEvent): Promise<void> {
    await this.redis.xadd(REQUEST_STREAM, "MAXLEN", "~", MAX_LEN, "*", "d", JSON.stringify(e));
  }

  /** Most recent entries, oldest first. */
  async recent<T>(stream: string, count: number): Promise<StreamEntry<T>[]> {
    const rows = await this.redis.xrevrange(stream, "+", "-", "COUNT", count);
    return rows.map(parse<T>).reverse();
  }

  /**
   * Entries strictly after `afterId` (non-blocking XREAD). The boundary filter is
   * redundant on real Redis but guards against emulators that include it.
   */
  async after<T>(stream: string, afterId: string, count = 500): Promise<StreamEntry<T>[]> {
    const res = await this.redis.xread("COUNT", count, "STREAMS", stream, afterId);
    const rows = res?.[0]?.[1] ?? [];
    return rows.map(parse<T>).filter((e) => e.id !== afterId);
  }

  /** Id of the newest entry, or "0-0" when the stream is empty. */
  async lastId(stream: string): Promise<string> {
    const [row] = await this.redis.xrevrange(stream, "+", "-", "COUNT", 1);
    return row?.[0] ?? "0-0";
  }

  async topToday(limit = 10): Promise<{ code: string; clicks: number }[]> {
    const flat = await this.redis.zrevrange(leaderboardKey(utcDay()), 0, limit - 1, "WITHSCORES");
    const out: { code: string; clicks: number }[] = [];
    for (let i = 0; i < flat.length; i += 2)
      out.push({ code: flat[i]!, clicks: Number(flat[i + 1]) });
    return out;
  }
}

function parse<T>([id, fields]: [string, string[]]): StreamEntry<T> {
  const i = fields.indexOf("d");
  return { id, data: JSON.parse(fields[i + 1] ?? "null") as T };
}
