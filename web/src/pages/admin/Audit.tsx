import { fmtDateTime } from "../../lib/format";
import { Badge, Button, Card, Empty, ErrorText } from "../../components/ui";
import { usePaged } from "./use-paged";

type Entry = {
  id: number;
  action: string;
  target: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  adminEmail: string | null;
};

const tone = (action: string) =>
  action.endsWith("delete") || action.endsWith("disable")
    ? "red"
    : action.startsWith("admin.log")
      ? "gray"
      : "blue";

export function Audit() {
  const { items, loading, error, hasMore, loadMore } = usePaged<Entry>("/api/admin/audit");
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Audit log</h1>
      <ErrorText>{error}</ErrorText>
      <Card>
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((e) => (
            <li
              key={e.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm"
            >
              <span className="w-40 font-mono text-xs text-slate-400">
                {fmtDateTime(e.createdAt)}
              </span>
              <Badge tone={tone(e.action)}>{e.action}</Badge>
              {e.target && <span className="font-medium">{e.target}</span>}
              <span className="ml-auto text-xs text-slate-500">
                {e.adminEmail ?? "deleted admin"}
              </span>
            </li>
          ))}
        </ul>
        {!loading && items.length === 0 && <Empty>No admin activity yet.</Empty>}
      </Card>
      {hasMore && (
        <Button variant="secondary" onClick={loadMore} disabled={loading}>
          {loading ? "Loading…" : "Load more"}
        </Button>
      )}
    </div>
  );
}
