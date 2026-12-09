# Shortly: URL shortener with Redis caching and a real-time admin dashboard

[![CI](https://github.com/Seifwaelaz/url-shortener/actions/workflows/ci.yml/badge.svg)](https://github.com/Seifwaelaz/url-shortener/actions/workflows/ci.yml)

A link shortener built to show **caching, Redis data structures and real-time
systems** in a TypeScript stack: **Fastify 5**, **PostgreSQL**, **Redis**, and a
**React 19** SPA, deployed on **Vercel**.

**Live demo:** https://url-shortener-omega-indol.vercel.app · **Admin:** https://url-shortener-omega-indol.vercel.app/admin

|          Guest page           |           Admin dashboard (live)           |
| :---------------------------: | :----------------------------------------: |
| ![Guest page](docs/guest.png) | ![Admin overview](docs/admin-overview.png) |

## What it does

**Guests (no account):** shorten a URL with an optional custom alias and expiry. Links and
their management tokens are remembered in the browser, so guests can view click stats and
delete their own links without signing up.

**Admins (role-based accounts: `admin` / `viewer`):**

- **Live overview:** requests/s, cache hit rate, p95 latency, a traffic chart, a live click
  feed and a live request log, streamed over Server-Sent Events
- **Moderation:** search and filter every link, disable or delete abusive ones, effective on the
  very next redirect (the cache entry is evicted)
- **Anonymous creators:** links grouped by a salted hash of the creator's IP, enough to
  spot a spam burst without storing anyone's IP
- **Admin management and an audit log** of every admin action

## Architecture

```mermaid
flowchart LR
  G[Guest] -->|GET /:code| F
  A[Admin SPA] -->|SSE /api/admin/stream| F
  F[Fastify] -->|cache-aside| R[(Redis)]
  F -->|miss| P[(PostgreSQL)]
  F -. after response .-> R
  CRON[Cron / GH Actions] -->|/api/cron/flush| F
  F -->|batched upserts| P
```

| Redis structure                     | Used for                                                    |
| ----------------------------------- | ----------------------------------------------------------- |
| String `link:v2:{code}` (TTL)       | Cache-aside link lookups, including negative caching        |
| Hash `clicks:pending:{id}` + Set    | Write-behind click counters, flushed to Postgres in batches |
| Stream `events:clicks` / `requests` | Live dashboard feed: capped, ordered, resumable by id       |
| Sorted set `top:{day}`              | Real-time "top links today" leaderboard (`ZINCRBY`)         |
| Lua script (sliding window)         | Atomic rate limiting for link creation and admin login      |

## Design decisions

**Cache-aside with the failure modes handled.** Every redirect checks Redis first. Unknown
codes are _negatively cached_ for 60s, so bots scanning random codes can't push traffic through
to Postgres. TTLs get ±10% _jitter_ so entries written together don't expire together.
Concurrent misses for one code share a single DB query (_single-flight_), which prevents a
stampede on a viral link. If Redis goes down, lookups fall back to Postgres (tested). Creating
a link evicts any negative entry for that code. Disabling or deleting a link evicts it too.

**Write-behind analytics.** Writing a row per click would make Postgres the bottleneck of the
hottest endpoint. A click is instead two O(1) Redis operations, done _after_ the response is
sent (`waitUntil` on Vercel). A scheduled flush atomically takes each link's counters (Lua
`HGETALL` + `DEL`) and upserts them into one row per link per day. If the database write
fails, the counts are put back, so nothing is lost and nothing is double counted (both
tested). Stats merge Postgres and Redis, so they're exact even between flushes.

**302, not 301.** Browsers cache 301s forever, so later clicks would never be counted and
disabling a link wouldn't take effect.

**Real-time over SSE + Redis Streams.** Data only flows server → browser, so SSE is enough
(plain HTTP, no extra connection type), and `EventSource` reconnects automatically. Each event's
id _is_ its Redis stream id, so when a connection drops (Vercel caps function duration),
the browser sends `Last-Event-ID` and the server resumes exactly where it stopped. Pub/sub
would lose everything sent while disconnected.

**Sliding-window rate limiting.** A fixed window allows 2× the limit across a boundary. The
sliding-window counter weights the previous window by how much of it is still in range. It's
one atomic Lua script with O(1) memory per client. Admin login counts _failed_ attempts only,
per IP and per account.

**Admin security.** scrypt password hashes (built into Node). Session tokens are stored hashed,
so a leaked DB can't be replayed. Sessions last 12h and are revoked instantly when an admin is
disabled. The cookie is `HttpOnly` + `SameSite=Strict` and scoped to `/api/admin`, and writes
also require a same-origin `Origin` header. Guard rails stop an admin from locking themselves
out or removing the last admin. Response schemas act as an allow-list, so no field reaches a
client unless it's declared.

## Performance

CI runs a redirect benchmark against real Postgres 17 and Redis 7 containers
(`npm run bench`, autocannon, 50 connections, traffic skewed 80/20 toward popular links) and
posts the table to the job summary. Results from the CI run of 5 December 2026:

| Mode                | Req/s |   p50 |   p99 |
| ------------------- | ----: | ----: | ----: |
| No cache (Postgres) | 1,999 | 22 ms | 41 ms |
| Redis cache         | 3,867 | 11 ms | 27 ms |

The cache roughly doubles throughput and halves median latency. In CI the databases run on the
same machine as the app; across a real network the gap is usually larger.

## Testing

62 tests (Vitest), driven through `app.inject()` so they exercise the real HTTP layer.

- **Run twice in CI:** once against PGlite + a Redis emulator (zero setup, same as local), and
  once against **real Postgres 17 + Redis 7** service containers. The emulator has gaps (it
  mishandles `XRANGE` with ids, for example), and the real-services run catches them.
- Covered: cache hit/miss/negative/invalidation, single-flight, Redis outage, expiry, write-behind
  flush, failure rollback, idempotency, rate-limit boundary behaviour, auth, CSRF, roles,
  lockout guards, audit trail, and SSE snapshot + live events + `Last-Event-ID` resume.
- Coverage thresholds are enforced in CI.

## CI/CD

| Workflow     | What it does                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| `ci.yml`     | lint · typecheck (API + SPA) · build · tests ×2 · migrations in sync & idempotent · benchmark         |
| `deploy.yml` | after green CI: PR → Vercel preview + smoke test + PR comment; `main` → migrate → deploy → smoke test |
| `flush.yml`  | every 15 min, calls the analytics flush (Vercel Hobby cron is daily only)                             |

## Running locally

Requires Node 24. No database or Redis needed: it uses PGlite and an in-memory Redis emulator.

```bash
npm install
npm run admin:create -- --email you@example.com --name "You"   # prints a password
npm run dev                                                      # http://localhost:3000
```

| Script                 | Purpose                                         |
| ---------------------- | ----------------------------------------------- |
| `npm run check`        | lint + typecheck + format check + tests         |
| `npm run bench`        | cache on/off benchmark (use real DB/Redis URLs) |
| `npm run db:generate`  | SQL migration from schema changes               |
| `npm run db:migrate`   | apply migrations to `DATABASE_URL`              |
| `docker compose up -d` | optional real Postgres + Redis                  |

## Deploying

1. Create a Vercel project. Add **Neon** (Postgres) and **Upstash** (Redis) from the Vercel
   Marketplace, which sets `DATABASE_URL` / `REDIS_URL`. Then set `IP_HASH_SALT`, `CRON_SECRET`,
   `TRUST_PROXY=true` and `PUBLIC_BASE_URL`.
2. Add GitHub secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `DATABASE_URL`,
   `CRON_SECRET` (and optionally `PREVIEW_DATABASE_URL`, `VERCEL_AUTOMATION_BYPASS_SECRET`).
   Add the repo variable `PRODUCTION_URL`.
3. Push to `main`, then create the first admin against production:
   `DATABASE_URL=… npm run admin:create -- --email you@example.com`.

## API

| Method | Path                     | Auth          | Description                              |
| ------ | ------------------------ | ------------- | ---------------------------------------- |
| POST   | `/api/links`             | rate-limited  | create `{ url, alias?, expiresInDays? }` |
| GET    | `/:code`                 | none          | 302 redirect (`X-Cache` header)          |
| GET    | `/api/links/:code/stats` | manage token  | total + daily clicks                     |
| DELETE | `/api/links/:code`       | manage token  | delete a link                            |
| GET    | `/api/health`            | none          | DB + Redis health                        |
| *      | `/api/admin/*`           | admin session | dashboard API + SSE stream               |
