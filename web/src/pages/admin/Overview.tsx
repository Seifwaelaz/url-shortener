import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { api, type RequestEvent } from "../../lib/api";
import { fmtCompact, fmtNumber, fmtTime, hostOf } from "../../lib/format";
import { Badge, Bars, Card, CardHeader, Empty, Stat } from "../../components/ui";
import { useLiveStream, useNow } from "./use-live-stream";

type Overview = {
  totals: {
    total: number;
    disabled: number;
    expired: number;
    createdToday: number;
    clicks: number;
    pendingClicks: number;
    creators: number;
  };
  topToday: { code: string; clicks: number; url: string | null }[];
};

const WINDOW_S = 60;

export function Overview() {
  const live = useLiveStream();
  const now = useNow();
  const [overview, setOverview] = useState<Overview | null>(null);

  // Totals change slowly; the live panels below update per event.
  useEffect(() => {
    const load = () =>
      void api<Overview>("/api/admin/overview").then(setOverview).catch(console.error);
    load();
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, []);

  const metrics = useMemo(() => computeMetrics(live.requests, now), [live.requests, now]);
  const t = overview?.totals;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Overview</h1>
        <LiveIndicator status={live.status} />
      </div>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Totals">
        <Stat
          label="Links"
          value={t ? fmtNumber(t.total) : "…"}
          hint={t && `+${fmtNumber(t.createdToday)} today`}
        />
        <Stat
          label="Clicks (all time)"
          value={t ? fmtCompact(t.clicks) : "…"}
          hint={t && `${fmtNumber(t.pendingClicks)} buffered in Redis`}
        />
        <Stat label="Requests / s" value={metrics.rps.toFixed(1)} hint="last 10 s" />
        <Stat
          label="Cache hit rate"
          value={metrics.hitRate === null ? "—" : `${Math.round(metrics.hitRate * 100)}%`}
          hint="redirects, last 60 s"
        />
        <Stat
          label="p95 latency"
          value={metrics.p95 === null ? "—" : `${metrics.p95} ms`}
          hint="last 60 s"
        />
        <Stat
          label="Creators"
          value={t ? fmtNumber(t.creators) : "…"}
          hint={t && `${fmtNumber(t.disabled)} links disabled`}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Traffic"
            action={
              <span className="text-xs text-slate-400">requests per second, last {WINDOW_S}s</span>
            }
          />
          <div className="p-4">
            <Bars
              data={metrics.perSecond}
              height={120}
              label="Requests per second over the last minute"
            />
            <div className="mt-2 flex justify-between text-xs text-slate-400">
              <span>-{WINDOW_S}s</span>
              <span>now</span>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader title="Top links today" />
          {!overview || overview.topToday.length === 0 ? (
            <Empty>No clicks yet today.</Empty>
          ) : (
            <ol className="divide-y divide-slate-100 dark:divide-slate-800">
              {overview.topToday.map((l, i) => (
                <li key={l.code} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <span className="w-4 text-xs text-slate-400 tabular-nums">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/admin/links?q=${encodeURIComponent(l.code)}`}
                      className="font-medium hover:underline"
                    >
                      /{l.code}
                    </Link>
                    <p className="truncate text-xs text-slate-500">
                      {l.url ? hostOf(l.url) : "deleted"}
                    </p>
                  </div>
                  <span className="font-semibold tabular-nums">{fmtNumber(l.clicks)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader title="Live clicks" />
          {live.clicks.length === 0 ? (
            <Empty>Waiting for clicks…</Empty>
          ) : (
            <ul className="max-h-[28rem] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
              {live.clicks.slice(0, 50).map((c, i) => (
                <li key={`${c.at}-${i}`} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <span className="font-mono text-xs text-slate-400">{fmtTime(c.at)}</span>
                  <span className="flex-1 truncate font-medium">/{c.code}</span>
                  {c.country && <span className="text-xs text-slate-500">{c.country}</span>}
                  {c.referrer && (
                    <span className="hidden truncate text-xs text-slate-400 sm:inline">
                      {c.referrer}
                    </span>
                  )}
                  <CacheBadge cache={c.cache} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader
            title="Request log"
            action={<span className="text-xs text-slate-400">live</span>}
          />
          {live.requests.length === 0 ? (
            <Empty>Waiting for requests…</Empty>
          ) : (
            <div className="max-h-[28rem] overflow-auto">
              <table className="min-w-full text-left font-mono text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-900">
                  <tr>
                    <th className="px-4 py-2 font-medium">Time</th>
                    <th className="px-2 py-2 font-medium">Method</th>
                    <th className="px-2 py-2 font-medium">Path</th>
                    <th className="px-2 py-2 font-medium">Status</th>
                    <th className="px-2 py-2 text-right font-medium">ms</th>
                    <th className="px-4 py-2 font-medium">Cache</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {live.requests.slice(0, 100).map((r, i) => (
                    <tr key={`${r.at}-${i}`}>
                      <td className="px-4 py-1.5 text-slate-400">{fmtTime(r.at)}</td>
                      <td className="px-2 py-1.5">{r.method}</td>
                      <td className="max-w-[16rem] truncate px-2 py-1.5" title={r.path}>
                        {r.path}
                      </td>
                      <td className={`px-2 py-1.5 font-semibold ${statusColor(r.status)}`}>
                        {r.status}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.ms}</td>
                      <td className="px-4 py-1.5">{r.cache && <CacheBadge cache={r.cache} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function computeMetrics(requests: RequestEvent[], now: number) {
  const perSecond = Array.from({ length: WINDOW_S }, (_, i) => ({
    key: String(i),
    value: 0,
    title: "",
  }));
  let last10 = 0;
  let hits = 0;
  let cached = 0;
  const latencies: number[] = [];
  for (const r of requests) {
    const age = (now - r.at) / 1000;
    if (age < 0 || age >= WINDOW_S) continue;
    const bucket = perSecond[WINDOW_S - 1 - Math.floor(age)];
    if (bucket) bucket.value++;
    if (age < 10) last10++;
    latencies.push(r.ms);
    if (r.cache === "HIT" || r.cache === "MISS") {
      cached++;
      if (r.cache === "HIT") hits++;
    }
  }
  perSecond.forEach((b, i) => (b.title = `${WINDOW_S - i}s ago: ${b.value} req`));
  latencies.sort((a, b) => a - b);
  return {
    perSecond,
    rps: last10 / 10,
    hitRate: cached > 0 ? hits / cached : null,
    p95: latencies.length
      ? (latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? null)
      : null,
  };
}

function statusColor(status: number) {
  if (status >= 500) return "text-rose-600 dark:text-rose-400";
  if (status >= 400) return "text-amber-600 dark:text-amber-400";
  if (status >= 300) return "text-sky-600 dark:text-sky-400";
  return "text-emerald-600 dark:text-emerald-400";
}

function CacheBadge({ cache }: { cache: string }) {
  return (
    <Badge tone={cache === "HIT" ? "green" : cache === "MISS" ? "amber" : "gray"}>{cache}</Badge>
  );
}

function LiveIndicator({ status }: { status: string }) {
  const live = status === "live";
  return (
    <span className="flex items-center gap-2 text-xs text-slate-500" aria-live="polite">
      <span className={`relative flex size-2.5`}>
        {live && (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
        )}
        <span
          className={`relative inline-flex size-2.5 rounded-full ${live ? "bg-emerald-500" : "bg-amber-500"}`}
        />
      </span>
      {live ? "Live" : status === "connecting" ? "Connecting…" : "Reconnecting…"}
    </span>
  );
}
