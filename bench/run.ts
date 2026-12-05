/**
 * Redirect throughput/latency with the Redis cache on vs. off.
 *
 *   DATABASE_URL=postgres://… REDIS_URL=redis://… npm run bench
 *
 * Only meaningful against real, networked Postgres and Redis (CI runs it against
 * service containers and publishes the table in the job summary). With the local
 * in-process defaults both stores live in the same process, so the comparison
 * says nothing about production.
 *
 * Traffic is skewed like real link traffic: 80% of requests hit 20 popular links,
 * the rest are spread over 1,000 links.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import autocannon from "autocannon";
import { buildApp } from "../src/build-app.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/client.js";
import { createRedis } from "../src/redis.js";

const DURATION_S = Number(process.env.BENCH_DURATION ?? 15);
const CONNECTIONS = Number(process.env.BENCH_CONNECTIONS ?? 50);
const LINKS = 1_000;
const HOT = 20;

type Result = { mode: string; rps: number; p50: number; p90: number; p99: number; errors: number };

async function run(cacheEnabled: boolean): Promise<Result> {
  const config = loadConfig({
    ...process.env,
    LOG_LEVEL: "warn",
    CACHE_ENABLED: String(cacheEnabled),
    RATE_LIMIT_CREATE_PER_MIN: "1000000",
  });
  const { db, close } = await createDatabase(config.DATABASE_URL);
  const redis = await createRedis(config.REDIS_URL, { keyPrefix: `bench:${Date.now()}:` });
  const app = buildApp({ config, db, redis });

  const codes: string[] = [];
  for (let i = 0; i < LINKS; i++) {
    const { link } = await app.services.links.create({ url: `https://example.com/page/${i}` });
    codes.push(link.code);
  }
  const address = await app.listen({ port: 0, host: "127.0.0.1" });

  const pick = () =>
    Math.random() < 0.8
      ? codes[Math.floor(Math.random() * HOT)]!
      : codes[Math.floor(Math.random() * LINKS)]!;

  const result = await autocannon({
    url: address,
    connections: CONNECTIONS,
    duration: DURATION_S,
    requests: [{ method: "GET", setupRequest: (req) => ({ ...req, path: `/${pick()}` }) }],
  });

  await app.close();
  await Promise.allSettled([close(), redis.quit()]);
  return {
    mode: cacheEnabled ? "Redis cache" : "No cache (Postgres only)",
    rps: Math.round(result.requests.average),
    p50: result.latency.p50,
    p90: result.latency.p90,
    p99: result.latency.p99,
    errors: result.errors + result.non2xx - result["3xx"], // 302s are the success case
  };
}

const results = [await run(false), await run(true)];
const [off, on] = results as [Result, Result];

const table = [
  `### Redirect benchmark (${CONNECTIONS} connections, ${DURATION_S}s per run)`,
  "",
  "| Mode | Req/s | p50 | p90 | p99 | Errors |",
  "|---|---:|---:|---:|---:|---:|",
  ...results.map(
    (r) => `| ${r.mode} | ${r.rps} | ${r.p50} ms | ${r.p90} ms | ${r.p99} ms | ${r.errors} |`,
  ),
  "",
  `Throughput ×${(on.rps / off.rps).toFixed(2)} · p99 ${off.p99} ms → ${on.p99} ms`,
].join("\n");

console.log(`\n${table}\n`);
writeFileSync("bench/results.json", JSON.stringify(results, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
