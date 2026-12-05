import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { dailyClicks } from "../src/db/schema.js";
import { createLink, createTestApp } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const flush = () =>
  app.inject({ url: "/api/cron/flush", headers: auth("test-cron-secret-0123456789") });

async function click(code: string, times: number) {
  for (let i = 0; i < times; i++) await app.inject(`/${code}`);
  await app.services.background.drain();
}

async function stats(code: string, token: string) {
  const res = await app.inject({ url: `/api/links/${code}/stats`, headers: auth(token) });
  return res.json<{ totalClicks: number; daily: { day: string; count: number }[] }>();
}

describe("click analytics", () => {
  it("requires the manage token for stats", async () => {
    const { code } = await createLink(app);
    expect((await app.inject(`/api/links/${code}/stats`)).statusCode).toBe(401);
  });

  it("counts clicks exactly before and after a flush", async () => {
    const { code, manageToken } = await createLink(app);
    const today = new Date().toISOString().slice(0, 10);

    await click(code, 3);
    // Not flushed yet: served from Redis pending counters.
    expect(await stats(code, manageToken)).toMatchObject({
      totalClicks: 3,
      daily: [{ day: today, count: 3 }],
    });

    expect((await flush()).json()).toMatchObject({ clicks: 3 });
    expect(await stats(code, manageToken)).toMatchObject({
      totalClicks: 3,
      daily: [{ day: today, count: 3 }],
    });

    // Flushed and pending counts merge.
    await click(code, 2);
    expect((await stats(code, manageToken)).totalClicks).toBe(5);
    await flush();
    const after = await stats(code, manageToken);
    expect(after).toMatchObject({ totalClicks: 5, daily: [{ day: today, count: 5 }] });
  });

  it("is idempotent: flushing twice doesn't double count", async () => {
    const { code, manageToken } = await createLink(app);
    await click(code, 4);
    await flush();
    expect((await flush()).json()).toMatchObject({ clicks: 0 });
    expect((await stats(code, manageToken)).totalClicks).toBe(4);
  });

  it("puts counts back if the database write fails", async () => {
    const { code, manageToken } = await createLink(app);
    await click(code, 2);

    const spy = vi.spyOn(app.deps.db, "transaction").mockRejectedValueOnce(new Error("db down"));
    expect((await flush()).statusCode).toBe(500);
    spy.mockRestore();

    expect((await stats(code, manageToken)).totalClicks).toBe(2); // nothing lost
    await flush();
    expect((await stats(code, manageToken)).totalClicks).toBe(2); // nothing duplicated
  });

  it("skips clicks for links deleted before the flush", async () => {
    const { code, manageToken } = await createLink(app);
    await click(code, 1);
    const link = await app.services.links.authorize(code, manageToken);
    await app.services.links.delete(link!);

    expect((await flush()).statusCode).toBe(200);
    const rows = await app.deps.db
      .select()
      .from(dailyClicks)
      .where(eq(dailyClicks.linkId, link!.id));
    expect(rows).toEqual([]);
  });

  it("does not count 404s or expired links", async () => {
    const { link, manageToken } = await app.services.links.create({
      url: "https://example.com",
      expiresAt: new Date(Date.now() - 1),
    });
    await click(link.code, 2);
    expect((await stats(link.code, manageToken)).totalClicks).toBe(0);
  });
});
