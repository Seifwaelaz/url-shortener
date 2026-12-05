import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../../lib/api";
import { fmtNumber, fmtRelative } from "../../lib/format";
import { Badge, Card, Empty, ErrorText } from "../../components/ui";

type Creator = {
  creatorHash: string;
  links: number;
  clicks: number;
  disabled: number;
  lastCreatedAt: string;
};

export function Creators() {
  const [items, setItems] = useState<Creator[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: Creator[] }>("/api/admin/creators")
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Creators</h1>
        <p className="mt-1 text-sm text-slate-500">
          Guests are anonymous. Each creator is a salted hash of their IP, enough to spot a spam
          burst and moderate it, without storing anyone&apos;s IP address.
        </p>
      </div>
      <ErrorText>{error}</ErrorText>
      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
            <tr>
              <th className="px-4 py-2 font-medium">Creator</th>
              <th className="px-4 py-2 text-right font-medium">Links</th>
              <th className="px-4 py-2 text-right font-medium">Clicks</th>
              <th className="px-4 py-2 font-medium">Moderation</th>
              <th className="px-4 py-2 font-medium">Last link</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {items?.map((c) => (
              <tr key={c.creatorHash}>
                <td className="px-4 py-2 font-mono text-xs">
                  <Link to={`/admin/links?creator=${c.creatorHash}`} className="hover:underline">
                    {c.creatorHash}
                  </Link>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{fmtNumber(c.links)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{fmtNumber(c.clicks)}</td>
                <td className="px-4 py-2">
                  {c.disabled > 0 ? (
                    <Badge tone="red">{c.disabled} disabled</Badge>
                  ) : (
                    <Badge>clean</Badge>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-500">{fmtRelative(c.lastCreatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {items?.length === 0 && <Empty>No links created yet.</Empty>}
      </Card>
    </div>
  );
}
