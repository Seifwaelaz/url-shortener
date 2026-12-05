import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorMessage, type CreatedLink, type LinkStats } from "../lib/api";
import { fmtNumber, fmtRelative, hostOf } from "../lib/format";
import { useGuestLinks, type GuestLink } from "../lib/guest-links";
import { Badge, Bars, Button, Card, CopyButton, ErrorText, Input } from "../components/ui";

export function Home() {
  const { links, add, remove } = useGuestLinks();
  const [latest, setLatest] = useState<CreatedLink | null>(null);

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 py-5">
        <span className="text-lg font-bold tracking-tight">
          short<span className="text-indigo-600 dark:text-indigo-400">ly</span>
        </span>
        <Link
          to="/admin"
          className="text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
        >
          Admin
        </Link>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-20">
        <section className="py-10 text-center">
          <h1 className="text-4xl font-bold tracking-tight text-balance sm:text-5xl">
            Short links, real-time clicks.
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-pretty text-slate-600 dark:text-slate-400">
            Paste a long URL to get a short one. No account needed. Your links are remembered in
            this browser, so you can check their clicks any time.
          </p>
        </section>

        <ShortenForm
          onCreated={(link) => {
            add(link);
            setLatest(link);
          }}
        />

        {latest && (
          <Card className="mt-4 p-4">
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              Your short link is ready
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <a
                href={latest.shortUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xl font-semibold break-all text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {latest.shortUrl.replace(/^https?:\/\//, "")}
              </a>
              <CopyButton text={latest.shortUrl} />
            </div>
            <p className="mt-1 truncate text-sm text-slate-500">→ {latest.url}</p>
          </Card>
        )}

        <section className="mt-12">
          <h2 className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-300">
            Your links{" "}
            {links.length > 0 && <span className="text-slate-400">({links.length})</span>}
          </h2>
          {links.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500 dark:border-slate-700">
              Links you create appear here.
            </p>
          ) : (
            <ul className="space-y-2">
              {links.map((l) => (
                <GuestLinkRow key={l.code} link={l} onRemove={() => remove(l.code)} />
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

function ShortenForm({ onCreated }: { onCreated: (l: CreatedLink) => void }) {
  const [url, setUrl] = useState("");
  const [alias, setAlias] = useState("");
  const [days, setDays] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const link = await api<CreatedLink>("/api/links", {
        method: "POST",
        body: {
          url: /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`, // allow "example.com"
          ...(alias && { alias }),
          ...(days && { expiresInDays: Number(days) }),
        },
      });
      onCreated(link);
      setUrl("");
      setAlias("");
      setDays("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="p-3">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            aria-label="Long URL"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/a/very/long/link"
            className="min-w-0 flex-1 rounded-lg border-0 bg-slate-50 px-4 py-3 text-base ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-indigo-600 dark:bg-slate-950 dark:ring-slate-800"
          />
          <Button type="submit" disabled={pending} className="py-3 sm:px-6">
            {pending ? "Shortening…" : "Shorten"}
          </Button>
        </div>
        <button
          type="button"
          onClick={() => setShowOptions((s) => !s)}
          className="text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
          aria-expanded={showOptions}
        >
          {showOptions ? "− Hide options" : "+ Custom alias & expiry"}
        </button>
        {showOptions && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Custom alias"
              name="alias"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="my-link"
              hint="3–32 letters, digits, - or _"
            />
            <Input
              label="Expires after (days)"
              name="days"
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              placeholder="Never"
            />
          </div>
        )}
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}

function GuestLinkRow({ link, onRemove }: { link: GuestLink; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<(LinkStats & { series: Series }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [now] = useState(Date.now); // captured once: render stays pure
  const auth = { authorization: `Bearer ${link.manageToken}` };

  async function toggle() {
    setOpen((o) => !o);
    if (open) return;
    try {
      const s = await api<LinkStats>(`/api/links/${link.code}/stats`, { headers: auth });
      setStats({ ...s, series: last30Days(s.daily, Date.now()) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function del() {
    try {
      await api(`/api/links/${link.code}`, { method: "DELETE", headers: auth });
    } catch {
      // Already gone (deleted elsewhere or by a moderator): forget it either way.
    }
    onRemove();
  }

  const expired = link.expiresAt && Date.parse(link.expiresAt) < now;

  return (
    <li>
      <Card>
        <div className="flex items-center gap-3 p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <a
                href={link.shortUrl}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                /{link.code}
              </a>
              {expired && <Badge tone="amber">expired</Badge>}
            </div>
            <p className="truncate text-xs text-slate-500">
              {hostOf(link.url)} · {fmtRelative(link.createdAt)}
            </p>
          </div>
          <CopyButton text={link.shortUrl} />
          <Button variant="ghost" size="sm" onClick={() => void toggle()} aria-expanded={open}>
            {open ? "Hide" : "Stats"}
          </Button>
        </div>
        {open && (
          <div className="border-t border-slate-100 p-3 dark:border-slate-800">
            {error ? (
              <ErrorText>{error}</ErrorText>
            ) : !stats ? (
              <p className="text-sm text-slate-500">Loading…</p>
            ) : (
              <>
                <div className="mb-2 flex items-baseline justify-between">
                  <p className="text-sm">
                    <span className="text-lg font-semibold tabular-nums">
                      {fmtNumber(stats.totalClicks)}
                    </span>{" "}
                    <span className="text-slate-500">clicks</span>
                  </p>
                  <p className="text-xs text-slate-400">last 30 days</p>
                </div>
                <Bars data={stats.series} label={`Clicks per day for ${link.code}`} />
              </>
            )}
            <div className="mt-3 flex justify-end">
              {confirming ? (
                <span className="flex items-center gap-2 text-sm">
                  Delete this link for everyone?
                  <Button variant="danger" size="sm" onClick={() => void del()}>
                    Delete
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
                  Delete link
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>
    </li>
  );
}

type Series = { key: string; value: number }[];

/** Last 30 UTC days, including days with zero clicks. */
function last30Days(daily: { day: string; count: number }[], now: number): Series {
  const byDay = new Map(daily.map((d) => [d.day, d.count]));
  return Array.from({ length: 30 }, (_, i) => {
    const day = new Date(now - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    return { key: day, value: byDay.get(day) ?? 0 };
  });
}
