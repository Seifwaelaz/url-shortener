import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { api, errorMessage, type AdminLink } from "../../lib/api";
import { fmtDateTime, fmtNumber, hostOf } from "../../lib/format";
import { Badge, Button, Card, Empty, ErrorText } from "../../components/ui";
import { useCanEdit } from "./auth";
import { usePaged } from "./use-paged";

const STATUSES = ["all", "active", "disabled", "expired"] as const;

export function Links() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const status = params.get("status") ?? "all";
  const creator = params.get("creator") ?? "";
  const qs = new URLSearchParams({ ...(q && { q }), status, ...(creator && { creator }) });
  const { items, setItems, loading, error, hasMore, loadMore } = usePaged<AdminLink>(
    `/api/admin/links?${qs}`,
  );
  const canEdit = useCanEdit();
  const [now] = useState(Date.now); // captured once: render stays pure
  const [actionError, setActionError] = useState<string | null>(null);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  async function setDisabled(link: AdminLink, disabled: boolean) {
    setActionError(null);
    try {
      const r = await api<{ disabledAt: string | null }>(
        `/api/admin/links/${link.code}/${disabled ? "disable" : "enable"}`,
        { method: "POST" },
      );
      setItems((prev) =>
        prev.map((l) => (l.id === link.id ? { ...l, disabledAt: r.disabledAt } : l)),
      );
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  async function remove(link: AdminLink) {
    setActionError(null);
    try {
      await api(`/api/admin/links/${link.code}`, { method: "DELETE" });
      setItems((prev) => prev.filter((l) => l.id !== link.id));
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Links</h1>
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox initial={q} onSearch={(v) => update("q", v)} />
        <div className="flex gap-1" role="group" aria-label="Filter by status">
          {STATUSES.map((s) => (
            <Button
              key={s}
              size="sm"
              variant={status === s ? "primary" : "secondary"}
              onClick={() => update("status", s)}
            >
              {s}
            </Button>
          ))}
        </div>
        {creator && (
          <Badge tone="blue">
            creator {creator}{" "}
            <button
              className="ml-1"
              aria-label="Clear creator filter"
              onClick={() => update("creator", "")}
            >
              ×
            </button>
          </Badge>
        )}
      </div>
      <ErrorText>{error ?? actionError}</ErrorText>

      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
            <tr>
              <th className="px-4 py-2 font-medium">Code</th>
              <th className="px-4 py-2 font-medium">Destination</th>
              <th className="px-4 py-2 text-right font-medium">Clicks</th>
              <th className="px-4 py-2 font-medium">Created</th>
              <th className="px-4 py-2 font-medium">Status</th>
              {canEdit && <th className="px-4 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((l) => (
              <tr key={l.id}>
                <td className="px-4 py-2 font-medium">/{l.code}</td>
                <td className="max-w-xs px-4 py-2">
                  <a
                    href={l.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="block truncate text-slate-600 hover:underline dark:text-slate-300"
                    title={l.url}
                  >
                    {hostOf(l.url)}
                    <span className="text-slate-400">
                      {l.url.slice(l.url.indexOf(hostOf(l.url)) + hostOf(l.url).length)}
                    </span>
                  </a>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{fmtNumber(l.clickCount)}</td>
                <td className="px-4 py-2 whitespace-nowrap text-slate-500">
                  {fmtDateTime(l.createdAt)}
                </td>
                <td className="px-4 py-2">
                  <LinkStatus link={l} now={now} />
                </td>
                {canEdit && (
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-2">
                      {l.disabledAt ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void setDisabled(l, false)}
                        >
                          Enable
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void setDisabled(l, true)}
                        >
                          Disable
                        </Button>
                      )}
                      <ConfirmDelete onConfirm={() => void remove(l)} />
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && items.length === 0 && <Empty>No links match.</Empty>}
      </Card>
      {hasMore && (
        <Button variant="secondary" onClick={loadMore} disabled={loading}>
          {loading ? "Loading…" : "Load more"}
        </Button>
      )}
    </div>
  );
}

function LinkStatus({ link, now }: { link: AdminLink; now: number }) {
  if (link.disabledAt) return <Badge tone="red">disabled</Badge>;
  if (link.expiresAt && Date.parse(link.expiresAt) < now)
    return <Badge tone="amber">expired</Badge>;
  return <Badge tone="green">active</Badge>;
}

function ConfirmDelete({ onConfirm }: { onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return confirming ? (
    <span className="flex gap-1">
      <Button size="sm" variant="danger" onClick={onConfirm}>
        Confirm
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  ) : (
    <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
      Delete
    </Button>
  );
}

export function SearchBox({
  initial,
  onSearch,
}: {
  initial: string;
  onSearch: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      role="search"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSearch(value.trim());
      }}
    >
      <input
        type="search"
        aria-label="Search links"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search code or URL…"
        className="w-64 rounded-lg border-0 bg-white px-3 py-1.5 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-indigo-600 dark:bg-slate-900 dark:ring-slate-700"
      />
    </form>
  );
}
