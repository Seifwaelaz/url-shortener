import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createLink, createTestApp, uniqueAlias } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe("POST /api/links", () => {
  it("creates a short link and returns a manage token", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/links",
      headers: { host: "sho.rt" },
      payload: { url: "https://example.com/a?b=c" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ code: string; shortUrl: string; manageToken: string }>();
    expect(body.code).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(body.shortUrl).toBe(`http://sho.rt/${body.code}`);
    expect(body.manageToken.length).toBeGreaterThan(30);
  });

  it("accepts a custom alias and rejects duplicates with 409", async () => {
    const alias = uniqueAlias();
    expect((await createLink(app, { alias })).code).toBe(alias);
    const dup = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: { url: "https://example.com", alias },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: { code: "ALIAS_TAKEN" } });
  });

  it.each([
    ["javascript:alert(1)", "INVALID_URL"],
    ["ftp://example.com/file", "INVALID_URL"],
    ["https://user:pass@example.com", "INVALID_URL"],
    ["not a url", "INVALID_URL"],
  ])("rejects %s", async (url, code) => {
    const res = await app.inject({ method: "POST", url: "/api/links", payload: { url } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code } });
  });

  it("refuses links that point back at the shortener (redirect loops)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/links",
      headers: { host: "sho.rt" },
      payload: { url: "https://sho.rt/abc" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("validates the body with readable errors", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/links",
      payload: { url: "https://example.com", alias: "api", expiresInDays: 0 },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: { code: string; details: { path: string }[] } }>();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.details.map((d) => d.path).sort()).toEqual(["alias", "expiresInDays"]);
  });
});

describe("GET /:code", () => {
  it("redirects with 302 and serves repeat lookups from cache", async () => {
    const { code } = await createLink(app, { url: "https://example.com/target" });

    const first = await app.inject(`/${code}`);
    expect(first.statusCode).toBe(302);
    expect(first.headers.location).toBe("https://example.com/target");
    expect(first.headers["x-cache"]).toBe("MISS");
    expect(first.headers["cache-control"]).toContain("no-store");

    const second = await app.inject(`/${code}`);
    expect(second.statusCode).toBe(302);
    expect(second.headers["x-cache"]).toBe("HIT");
  });

  it("returns 404 for unknown codes and caches the miss", async () => {
    const code = uniqueAlias();
    expect((await app.inject(`/${code}`)).headers["x-cache"]).toBe("MISS");
    const again = await app.inject(`/${code}`);
    expect(again.statusCode).toBe(404);
    expect(again.headers["x-cache"]).toBe("HIT");
  });

  it("clears a cached miss when that alias is created", async () => {
    const alias = uniqueAlias();
    expect((await app.inject(`/${alias}`)).statusCode).toBe(404); // now negatively cached
    await createLink(app, { alias, url: "https://example.com/fresh" });

    const res = await app.inject(`/${alias}`);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://example.com/fresh");
  });

  it("returns 410 for expired links", async () => {
    const { link } = await app.services.links.create({
      url: "https://example.com/old",
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await app.inject(`/${link.code}`);
    expect(res.statusCode).toBe(410);
  });
});

describe("DELETE /api/links/:code", () => {
  it("requires the manage token", async () => {
    const { code } = await createLink(app);
    expect((await app.inject({ method: "DELETE", url: `/api/links/${code}` })).statusCode).toBe(
      401,
    );
    const wrong = await app.inject({
      method: "DELETE",
      url: `/api/links/${code}`,
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("deletes the link and evicts it from the cache immediately", async () => {
    const { code, manageToken } = await createLink(app);
    await app.inject(`/${code}`);
    expect((await app.inject(`/${code}`)).headers["x-cache"]).toBe("HIT");

    const del = await app.inject({
      method: "DELETE",
      url: `/api/links/${code}`,
      headers: { authorization: `Bearer ${manageToken}` },
    });
    expect(del.statusCode).toBe(204);
    expect((await app.inject(`/${code}`)).statusCode).toBe(404);
  });
});

describe("ops endpoints", () => {
  it("reports health of both data stores", async () => {
    const res = await app.inject("/api/health");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", db: { ok: true }, redis: { ok: true } });
  });

  it("protects the flush endpoint with the cron secret", async () => {
    expect((await app.inject("/api/cron/flush")).statusCode).toBe(401);
    const ok = await app.inject({
      url: "/api/cron/flush",
      headers: { authorization: "Bearer test-cron-secret-0123456789" },
    });
    expect(ok.statusCode).toBe(200);
  });

  it.each(["/", "/admin", "/admin/links"])("serves the SPA shell at %s", async (url) => {
    const res = await app.inject(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain('<script type="module" src="/assets/app.js?v=');
    expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
  });
});
