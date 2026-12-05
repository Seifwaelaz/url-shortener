import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createLink, createTestApp, uniqueAlias } from "./helpers.js";

let app: FastifyInstance;
const HOST = "sho.rt";
const ORIGIN = `http://${HOST}`;

beforeAll(async () => {
  app = await createTestApp();
  await app.services.adminAuth.createAdmin({
    email: "root@example.com",
    name: "Root",
    password: "correct-horse-battery",
    role: "admin",
  });
  await app.services.adminAuth.createAdmin({
    email: "viewer@example.com",
    name: "Viewer",
    password: "correct-horse-battery",
    role: "viewer",
  });
});
afterAll(() => app.close());

async function login(email: string, password = "correct-horse-battery") {
  return app.inject({
    method: "POST",
    url: "/api/admin/auth/login",
    headers: { host: HOST, origin: ORIGIN },
    payload: { email, password },
  });
}

const cookieOf = (res: LightMyRequestResponse) => {
  const c = res.cookies.find((x) => x.name === "admin_session");
  if (!c) throw new Error("no session cookie");
  return `admin_session=${c.value}`;
};

/** Authenticated request helper, with a same-origin Origin header by default. */
const as =
  (cookie: string) =>
  (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: object,
    origin: string | null = ORIGIN,
  ) =>
    app.inject({
      method,
      url,
      payload,
      headers: { host: HOST, cookie, ...(origin ? { origin } : {}) },
    });

describe("admin auth", () => {
  it("logs in with a hardened session cookie", async () => {
    const res = await login("ROOT@example.com");
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === "admin_session")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Strict");
    expect(cookie.path).toBe("/api/admin");
    expect(res.json()).toMatchObject({ admin: { email: "root@example.com", role: "admin" } });
  });

  it("rejects bad credentials with a generic message", async () => {
    const wrong = await login("root@example.com", "nope");
    const unknown = await login("nobody@example.com", "nope");
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it("rate-limits login attempts per account", async () => {
    const email = "target@example.com";
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await login(email, "guess")).statusCode);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
  });

  it("blocks cross-origin login and state changes (CSRF)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/auth/login",
      headers: { host: HOST, origin: "https://evil.example" },
      payload: { email: "root@example.com", password: "correct-horse-battery" },
    });
    expect(res.statusCode).toBe(403);

    const req = as(cookieOf(await login("root@example.com")));
    const { code } = await createLink(app);
    expect(
      (await req("POST", `/api/admin/links/${code}/disable`, {}, "https://evil.example"))
        .statusCode,
    ).toBe(403);
    expect((await req("POST", `/api/admin/links/${code}/disable`, {}, null)).statusCode).toBe(403);
  });

  it("requires a session for every admin endpoint", async () => {
    for (const url of [
      "/api/admin/me",
      "/api/admin/overview",
      "/api/admin/links",
      "/api/admin/stream",
    ]) {
      expect((await app.inject(url)).statusCode).toBe(401);
    }
  });

  it("logs out and revokes the session server-side", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    expect((await req("POST", "/api/admin/auth/logout")).statusCode).toBe(204);
    expect((await req("GET", "/api/admin/me")).statusCode).toBe(401);
  });
});

describe("roles and moderation", () => {
  it("lets viewers read but not change anything", async () => {
    const req = as(cookieOf(await login("viewer@example.com")));
    const { code } = await createLink(app);
    expect((await req("GET", "/api/admin/links")).statusCode).toBe(200);
    expect((await req("POST", `/api/admin/links/${code}/disable`)).statusCode).toBe(403);
    expect((await req("DELETE", `/api/admin/links/${code}`)).statusCode).toBe(403);
  });

  it("disables a link instantly, even when it's cached", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    const { code } = await createLink(app);
    await app.inject(`/${code}`);
    expect((await app.inject(`/${code}`)).headers["x-cache"]).toBe("HIT");

    expect((await req("POST", `/api/admin/links/${code}/disable`)).statusCode).toBe(200);
    const blocked = await app.inject(`/${code}`);
    expect(blocked.statusCode).toBe(410);
    expect(blocked.json()).toMatchObject({ error: { code: "DISABLED" } });

    expect((await req("POST", `/api/admin/links/${code}/enable`)).statusCode).toBe(200);
    expect((await app.inject(`/${code}`)).statusCode).toBe(302);
  });

  it("searches and filters links", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    const alias = uniqueAlias();
    await createLink(app, { alias, url: "https://findme.example/page" });
    await req("POST", `/api/admin/links/${alias}/disable`);

    const found = (await req("GET", "/api/admin/links?q=findme")).json<{
      items: { code: string }[];
    }>();
    expect(found.items.map((i) => i.code)).toEqual([alias]);
    const disabled = (await req("GET", "/api/admin/links?status=disabled")).json<{
      items: { code: string }[];
    }>();
    expect(disabled.items.map((i) => i.code)).toContain(alias);
    const active = (await req("GET", "/api/admin/links?status=active")).json<{
      items: { code: string }[];
    }>();
    expect(active.items.map((i) => i.code)).not.toContain(alias);
  });

  it("groups links by anonymous creator without exposing IPs", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    await createLink(app);
    const { items } = (await req("GET", "/api/admin/creators")).json<{
      items: { creatorHash: string; links: number }[];
    }>();
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.creatorHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(items)).not.toContain("127.0.0.1");
  });

  it("records an audit trail of admin actions", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    const { code } = await createLink(app);
    await req("POST", `/api/admin/links/${code}/disable`);
    await req("DELETE", `/api/admin/links/${code}`);
    const { items } = (await req("GET", "/api/admin/audit")).json<{
      items: { action: string; target: string; adminEmail: string }[];
    }>();
    expect(items.slice(0, 2)).toMatchObject([
      { action: "link.delete", target: code, adminEmail: "root@example.com" },
      { action: "link.disable", target: code },
    ]);
  });
});

describe("admin accounts", () => {
  it("creates admins with strong passwords only", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    const weak = await req("POST", "/api/admin/admins", {
      email: "new@example.com",
      name: "New",
      password: "short",
      role: "viewer",
    });
    expect(weak.statusCode).toBe(400);
    const ok = await req("POST", "/api/admin/admins", {
      email: "new@example.com",
      name: "New",
      password: "a-very-long-password",
      role: "viewer",
    });
    expect(ok.statusCode).toBe(201);
    const dup = await req("POST", "/api/admin/admins", {
      email: "NEW@example.com",
      name: "Dup",
      password: "a-very-long-password",
      role: "viewer",
    });
    expect(dup.statusCode).toBe(409);
  });

  it("prevents self-lockout", async () => {
    const res = await login("root@example.com");
    const me = res.json<{ admin: { id: string } }>().admin;
    const req = as(cookieOf(res));
    const r = await req("PATCH", `/api/admin/admins/${me.id}`, { disabled: true });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { code: "SELF_LOCKOUT" } });
  });

  it("revokes access immediately when an admin is disabled", async () => {
    const rootReq = as(cookieOf(await login("root@example.com")));
    await rootReq("POST", "/api/admin/admins", {
      email: "temp@example.com",
      name: "Temp",
      password: "a-very-long-password",
      role: "viewer",
    });
    const tempRes = await login("temp@example.com", "a-very-long-password");
    const tempReq = as(cookieOf(tempRes));
    const tempId = tempRes.json<{ admin: { id: string } }>().admin.id;

    expect((await tempReq("GET", "/api/admin/me")).statusCode).toBe(200);
    await rootReq("PATCH", `/api/admin/admins/${tempId}`, { disabled: true });
    expect((await tempReq("GET", "/api/admin/me")).statusCode).toBe(401);
    expect((await login("temp@example.com", "a-very-long-password")).statusCode).toBe(401);
  });
});

describe("realtime", () => {
  it("shows today's top links and click totals on the overview", async () => {
    const req = as(cookieOf(await login("root@example.com")));
    const { code } = await createLink(app, { url: "https://popular.example" });
    for (let i = 0; i < 6; i++) await app.inject(`/${code}`);
    await app.services.background.drain();

    const body = (await req("GET", "/api/admin/overview")).json<{
      totals: { total: number; clicks: number; pendingClicks: number };
      topToday: { code: string; clicks: number; url: string }[];
    }>();
    expect(body.topToday[0]).toEqual({ code, clicks: 6, url: "https://popular.example/" });
    expect(body.totals.pendingClicks).toBeGreaterThanOrEqual(3);
  });

  it("streams a snapshot, then live clicks and requests, and resumes via Last-Event-ID", async () => {
    // A short-lived stream so inject() returns.
    const streamApp = await createTestApp({ ADMIN_STREAM_MAX_MS: "1500" });
    await streamApp.services.adminAuth.createAdmin({
      email: "s@example.com",
      name: "S",
      password: "correct-horse-battery",
      role: "viewer",
    });
    const loginRes = await streamApp.inject({
      method: "POST",
      url: "/api/admin/auth/login",
      headers: { host: HOST, origin: ORIGIN },
      payload: { email: "s@example.com", password: "correct-horse-battery" },
    });
    const cookie = cookieOf(loginRes);
    const { code } = await createLink(streamApp);
    await streamApp.inject(`/${code}`); // happens before the stream: part of the snapshot
    await streamApp.services.background.drain();

    const streamPromise = streamApp.inject({ url: "/api/admin/stream", headers: { cookie } });
    setTimeout(() => void streamApp.inject(`/${code}`), 300); // happens during the stream: live event
    const res = await streamPromise;

    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSse(res.body);
    const snapshot = events.find((e) => e.event === "snapshot")!;
    expect((snapshot.data as { clicks: unknown[] }).clicks).toHaveLength(1);
    const live = events.filter((e) => e.event === "click");
    expect(live).toHaveLength(1);
    expect(live[0]!.data).toMatchObject({ code, cache: "HIT" });
    expect(events.some((e) => e.event === "request")).toBe(true);

    // Reconnect with the last id seen: nothing old is replayed.
    const lastId = events.at(-1)!.id!;
    const resumed = await streamApp.inject({
      url: "/api/admin/stream",
      headers: { cookie, "last-event-id": lastId },
    });
    expect(parseSse(resumed.body).filter((e) => e.event === "click")).toHaveLength(0);
    await streamApp.close();
  });
});

function parseSse(body: string) {
  return body
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n");
      const get = (k: string) => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
      const data = get("data");
      return {
        id: get("id"),
        event: get("event"),
        data: data ? (JSON.parse(data) as unknown) : null,
      };
    })
    .filter((e) => e.event);
}
