import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errorMessage, type Admin, type AdminRole } from "../../lib/api";
import { fmtRelative } from "../../lib/format";
import { Badge, Button, Card, CardHeader, ErrorText, Input } from "../../components/ui";
import { useAuth, useCanEdit } from "./auth";

type AdminRow = Admin & {
  disabledAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
};

export function Admins() {
  const { admin: me } = useAuth();
  const canEdit = useCanEdit();
  const [items, setItems] = useState<AdminRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ items: AdminRow[] }>("/api/admin/admins")
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  async function patch(id: string, body: { role?: AdminRole; disabled?: boolean }) {
    setError(null);
    try {
      await api(`/api/admin/admins/${id}`, { method: "PATCH", body });
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Admins</h1>
      <ErrorText>{error}</ErrorText>
      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
            <tr>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Role</th>
              <th className="px-4 py-2 font-medium">Last sign-in</th>
              <th className="px-4 py-2 font-medium">Status</th>
              {canEdit && <th className="px-4 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((a) => {
              const self = a.id === me?.id;
              return (
                <tr key={a.id}>
                  <td className="px-4 py-2">
                    <p className="font-medium">
                      {a.name} {self && <span className="text-xs text-slate-400">(you)</span>}
                    </p>
                    <p className="text-xs text-slate-500">{a.email}</p>
                  </td>
                  <td className="px-4 py-2">
                    {canEdit && !self ? (
                      <select
                        aria-label={`Role for ${a.email}`}
                        value={a.role}
                        onChange={(e) => void patch(a.id, { role: e.target.value as AdminRole })}
                        className="rounded-md border-0 bg-white py-1 text-sm ring-1 ring-inset ring-slate-300 dark:bg-slate-900 dark:ring-slate-700"
                      >
                        <option value="admin">admin</option>
                        <option value="viewer">viewer</option>
                      </select>
                    ) : (
                      <Badge tone={a.role === "admin" ? "blue" : "gray"}>{a.role}</Badge>
                    )}
                  </td>
                  <td className="px-4 py-2 text-slate-500">
                    {a.lastLoginAt ? fmtRelative(a.lastLoginAt) : "never"}
                  </td>
                  <td className="px-4 py-2">
                    {a.disabledAt ? (
                      <Badge tone="red">disabled</Badge>
                    ) : (
                      <Badge tone="green">active</Badge>
                    )}
                  </td>
                  {canEdit && (
                    <td className="px-4 py-2 text-right">
                      {!self && (
                        <Button
                          size="sm"
                          variant={a.disabledAt ? "secondary" : "danger"}
                          onClick={() => void patch(a.id, { disabled: !a.disabledAt })}
                        >
                          {a.disabledAt ? "Enable" : "Disable"}
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      {canEdit && <CreateAdmin onCreated={load} />}
    </div>
  );
}

function CreateAdmin({ onCreated }: { onCreated: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setError(null);
    setPending(true);
    try {
      await api("/api/admin/admins", {
        method: "POST",
        body: {
          name: f.get("name"),
          email: f.get("email"),
          password: f.get("password"),
          role: f.get("role"),
        },
      });
      form.reset();
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Add an admin" />
      <form
        onSubmit={(e) => void submit(e)}
        className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
      >
        <Input label="Name" name="name" required />
        <Input label="Email" name="email" type="email" required />
        <Input
          label="Temporary password"
          name="password"
          type="password"
          minLength={12}
          required
          hint="12+ characters"
        />
        <div>
          <label
            htmlFor="role"
            className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Role
          </label>
          <select
            id="role"
            name="role"
            defaultValue="viewer"
            className="block w-full rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-inset ring-slate-300 dark:bg-slate-900 dark:ring-slate-700"
          >
            <option value="viewer">viewer (read-only)</option>
            <option value="admin">admin</option>
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add admin"}
        </Button>
        <div className="sm:col-span-2 lg:col-span-5">
          <ErrorText>{error}</ErrorText>
        </div>
      </form>
    </Card>
  );
}
