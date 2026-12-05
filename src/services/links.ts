import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Database } from "../db/client.js";
import { links, type Link } from "../db/schema.js";
import { generateCode, generateToken, hashToken, tokenMatches } from "../lib/codes.js";
import type { CachedLink, CacheResult, LinkCache } from "./link-cache.js";

export class AliasTakenError extends Error {
  constructor() {
    super("That alias is already taken");
  }
}

const isUniqueViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return (e.code ?? e.cause?.code) === "23505";
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

type CacheStatus = CacheResult["cache"];
export type ResolveResult =
  | { status: "found"; link: CachedLink; cache: CacheStatus }
  | { status: "expired" | "disabled"; link: CachedLink; cache: CacheStatus }
  | { status: "not_found"; cache: CacheStatus };

export type LinkStatusFilter = "all" | "active" | "disabled" | "expired";

export class LinkService {
  constructor(
    private readonly db: Database,
    private readonly cache: LinkCache,
  ) {}

  async create(input: {
    url: string;
    alias?: string | undefined;
    expiresAt?: Date | null | undefined;
    creatorHash?: string | null | undefined;
  }): Promise<{ link: Link; manageToken: string }> {
    const manageToken = generateToken();
    const values = {
      url: input.url,
      manageTokenHash: hashToken(manageToken),
      expiresAt: input.expiresAt ?? null,
      creatorHash: input.creatorHash ?? null,
    };

    // A random code collides with probability ~n/3.5e12; retry a few times anyway.
    const attempts = input.alias ? 1 : 5;
    for (let i = 0; i < attempts; i++) {
      const code = input.alias ?? generateCode();
      try {
        const [link] = await this.db
          .insert(links)
          .values({ ...values, code })
          .returning();
        // The code may have been negatively cached by an earlier lookup.
        await this.cache.invalidate(code);
        return { link: link!, manageToken };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (input.alias) throw new AliasTakenError();
      }
    }
    throw new Error("Could not generate a unique code");
  }

  /** The hot path: every redirect goes through here. */
  async resolve(code: string): Promise<ResolveResult> {
    const { link, cache } = await this.cache.get(code, async () => {
      const [row] = await this.db
        .select({
          id: links.id,
          url: links.url,
          expiresAt: links.expiresAt,
          disabledAt: links.disabledAt,
        })
        .from(links)
        .where(eq(links.code, code))
        .limit(1);
      return row
        ? {
            id: row.id,
            url: row.url,
            expiresAt: row.expiresAt?.toISOString() ?? null,
            disabled: row.disabledAt !== null,
          }
        : null;
    });
    if (!link) return { status: "not_found", cache };
    if (link.disabled) return { status: "disabled", link, cache };
    if (link.expiresAt && Date.parse(link.expiresAt) <= Date.now()) {
      return { status: "expired", link, cache };
    }
    return { status: "found", link, cache };
  }

  /** Returns the link only if `token` is its management token. */
  async authorize(code: string, token: string | undefined): Promise<Link | null> {
    if (!token) return null;
    const link = await this.findByCode(code);
    return link && tokenMatches(token, link.manageTokenHash) ? link : null;
  }

  async findByCode(code: string): Promise<Link | null> {
    const [row] = await this.db.select().from(links).where(eq(links.code, code)).limit(1);
    return row ?? null;
  }

  async delete(link: Pick<Link, "id" | "code">): Promise<void> {
    await this.db.delete(links).where(eq(links.id, link.id));
    await this.cache.invalidate(link.code);
  }

  /** Admin moderation: takes effect on the very next redirect (cache is evicted). */
  async setDisabled(code: string, disabled: boolean): Promise<Link | null> {
    const [row] = await this.db
      .update(links)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(eq(links.code, code))
      .returning();
    if (row) await this.cache.invalidate(code);
    return row ?? null;
  }

  /** Admin listing, newest first, keyset-paginated by id. */
  async list(opts: {
    q?: string | undefined;
    status?: LinkStatusFilter | undefined;
    creator?: string | undefined;
    before?: number | undefined;
    limit?: number | undefined;
  }) {
    const limit = opts.limit ?? 50;
    const where: SQL[] = [];
    if (opts.q) {
      const pattern = `%${escapeLike(opts.q)}%`;
      where.push(or(ilike(links.code, pattern), ilike(links.url, pattern))!);
    }
    if (opts.creator) where.push(eq(links.creatorHash, opts.creator));
    if (opts.before) where.push(lt(links.id, opts.before));
    const notExpired = or(isNull(links.expiresAt), gt(links.expiresAt, sql`now()`))!;
    if (opts.status === "disabled") where.push(isNotNull(links.disabledAt));
    if (opts.status === "expired") where.push(lt(links.expiresAt, sql`now()`));
    if (opts.status === "active") where.push(isNull(links.disabledAt), notExpired);

    const rows = await this.db
      .select({
        id: links.id,
        code: links.code,
        url: links.url,
        clickCount: links.clickCount,
        creatorHash: links.creatorHash,
        createdAt: links.createdAt,
        expiresAt: links.expiresAt,
        disabledAt: links.disabledAt,
      })
      .from(links)
      .where(and(...where))
      .orderBy(desc(links.id))
      .limit(limit + 1);
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
    };
  }

  async totals() {
    const [row] = await this.db
      .select({
        total: count(),
        disabled: sql<number>`count(*) filter (where ${links}.disabled_at is not null)`,
        expired: sql<number>`count(*) filter (where ${links}.expires_at <= now())`,
        createdToday: sql<number>`count(*) filter (where ${links}.created_at >= date_trunc('day', now()))`,
        flushedClicks: sql<number>`coalesce(sum(${links}.click_count), 0)`,
        creators: sql<number>`count(distinct ${links}.creator_hash)`,
      })
      .from(links);
    return {
      total: Number(row!.total),
      disabled: Number(row!.disabled),
      expired: Number(row!.expired),
      createdToday: Number(row!.createdToday),
      flushedClicks: Number(row!.flushedClicks),
      creators: Number(row!.creators),
    };
  }

  /** Anonymous creators ranked by links created: spots spam bursts at a glance. */
  async topCreators(limit = 20) {
    const rows = await this.db
      .select({
        creatorHash: links.creatorHash,
        links: count(),
        clicks: sql<number>`coalesce(sum(${links}.click_count), 0)`,
        disabled: sql<number>`count(*) filter (where ${links}.disabled_at is not null)`,
        lastCreatedAt: sql<Date>`max(${links}.created_at)`,
      })
      .from(links)
      .where(isNotNull(links.creatorHash))
      .groupBy(links.creatorHash)
      .orderBy(desc(count()))
      .limit(limit);
    return rows.map((r) => ({
      creatorHash: r.creatorHash!,
      links: Number(r.links),
      clicks: Number(r.clicks),
      disabled: Number(r.disabled),
      lastCreatedAt: new Date(r.lastCreatedAt).toISOString(),
    }));
  }
}
