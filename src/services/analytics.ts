import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Database } from "../db/client.js";
import { dailyClicks, links } from "../db/schema.js";

const DIRTY_SET = "clicks:dirty";
const PENDING_TOTAL = "clicks:pending-total"; // O(1) "clicks not yet flushed" for dashboards
const pendingKey = (linkId: number) => `clicks:pending:${linkId}`;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** Atomically read and clear a link's pending counters. */
const TAKE_SCRIPT = `
local v = redis.call('HGETALL', KEYS[1])
redis.call('DEL', KEYS[1])
return v`;

export type DailyCount = { day: string; count: number };

/**
 * Write-behind click analytics.
 *
 * Writing a row to Postgres on every redirect would make the database the
 * bottleneck of the hottest endpoint. Instead each click is two O(1) Redis ops
 * (HINCRBY a per-day counter, SADD the link to a "dirty" set). A scheduled flush
 * moves the counters into Postgres in batches as upserts. Stats merge flushed
 * (Postgres) and pending (Redis) counts, so they're exact even between flushes.
 */
export class Analytics {
  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
  ) {}

  async recordClick(linkId: number, at = new Date()): Promise<void> {
    await this.redis
      .multi()
      .hincrby(pendingKey(linkId), utcDay(at), 1)
      .sadd(DIRTY_SET, String(linkId))
      .incr(PENDING_TOTAL)
      .exec();
  }

  async pendingTotal(): Promise<number> {
    return Math.max(0, Number((await this.redis.get(PENDING_TOTAL)) ?? 0));
  }

  /** Moves pending counters into Postgres. Safe to run concurrently and repeatedly. */
  async flush(batchSize = 200): Promise<{ links: number; clicks: number }> {
    let totalLinks = 0;
    let totalClicks = 0;

    for (;;) {
      // SPOP hands each link id to exactly one concurrent flusher.
      // Real Redis returns [] for a missing set; some clients/emulators return null.
      const ids = ((await this.redis.spop(DIRTY_SET, batchSize)) ?? []).map(Number);
      if (ids.length === 0) break;

      const taken = await Promise.all(
        ids.map(async (id) => {
          const flat = (await this.redis.eval(TAKE_SCRIPT, 1, pendingKey(id))) as string[];
          const counts: DailyCount[] = [];
          for (let i = 0; i < flat.length; i += 2) {
            counts.push({ day: flat[i]!, count: Number(flat[i + 1]) });
          }
          return { id, counts };
        }),
      );
      const rows = taken.flatMap(({ id, counts }) => counts.map((c) => ({ linkId: id, ...c })));
      if (rows.length === 0) continue;

      try {
        await this.persist(rows);
      } catch (err) {
        // Put the counts back so no clicks are lost; the next flush retries them.
        await this.restore(rows);
        throw err;
      }
      const batchClicks = rows.reduce((n, r) => n + r.count, 0);
      await this.redis.decrby(PENDING_TOTAL, batchClicks);
      totalLinks += taken.filter((t) => t.counts.length > 0).length;
      totalClicks += batchClicks;
    }
    return { links: totalLinks, clicks: totalClicks };
  }

  async stats(
    linkId: number,
    flushedTotal: number,
    days = 30,
  ): Promise<{ total: number; daily: DailyCount[] }> {
    const since = utcDay(new Date(Date.now() - (days - 1) * 86_400_000));
    const [flushed, pending] = await Promise.all([
      this.db
        .select({ day: dailyClicks.day, count: dailyClicks.count })
        .from(dailyClicks)
        .where(and(eq(dailyClicks.linkId, linkId), gte(dailyClicks.day, since)))
        .orderBy(asc(dailyClicks.day)),
      this.redis.hgetall(pendingKey(linkId)),
    ]);

    const byDay = new Map(flushed.map((r) => [r.day, r.count]));
    let pendingTotal = 0;
    for (const [day, n] of Object.entries(pending)) {
      pendingTotal += Number(n);
      if (day >= since) byDay.set(day, (byDay.get(day) ?? 0) + Number(n));
    }
    const daily = [...byDay.entries()]
      .map(([day, count]) => ({ day, count }))
      .sort((a, b) => a.day.localeCompare(b.day));
    return { total: flushedTotal + pendingTotal, daily };
  }

  private async persist(rows: { linkId: number; day: string; count: number }[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Links deleted since the click was recorded are skipped (FK would fail).
      const linkIds = [...new Set(rows.map((r) => r.linkId))];
      const existing = await tx
        .select({ id: links.id })
        .from(links)
        .where(inArray(links.id, linkIds));
      const alive = new Set(existing.map((l) => l.id));
      const live = rows.filter((r) => alive.has(r.linkId));
      if (live.length === 0) return;

      await tx
        .insert(dailyClicks)
        .values(live)
        .onConflictDoUpdate({
          target: [dailyClicks.linkId, dailyClicks.day],
          set: { count: sql`${dailyClicks.count} + excluded.count` },
        });

      const totals = new Map<number, number>();
      for (const r of live) totals.set(r.linkId, (totals.get(r.linkId) ?? 0) + r.count);
      for (const [id, n] of totals) {
        await tx
          .update(links)
          .set({ clickCount: sql`${links.clickCount} + ${n}` })
          .where(eq(links.id, id));
      }
    });
  }

  private async restore(rows: { linkId: number; day: string; count: number }[]): Promise<void> {
    const multi = this.redis.multi();
    for (const r of rows) {
      multi.hincrby(pendingKey(r.linkId), r.day, r.count);
      multi.sadd(DIRTY_SET, String(r.linkId));
    }
    await multi.exec();
  }
}
