import { useState, type FormEvent } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { errorMessage } from "../../lib/api";
import { Badge, Button, Card, ErrorText, Input } from "../../components/ui";
import { useAuth } from "./auth";

const NAV = [
  { to: "/admin", label: "Overview", end: true },
  { to: "/admin/links", label: "Links" },
  { to: "/admin/creators", label: "Creators" },
  { to: "/admin/admins", label: "Admins" },
  { to: "/admin/audit", label: "Audit log" },
];

export function AdminLayout() {
  const { admin, loading, logout } = useAuth();
  if (loading) return <p className="p-8 text-sm text-slate-500">Loading…</p>;
  if (!admin) return <Login />;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link to="/admin" className="font-bold tracking-tight">
            short<span className="text-indigo-600 dark:text-indigo-400">ly</span>{" "}
            <span className="font-normal text-slate-400">admin</span>
          </Link>
          <nav className="flex flex-1 flex-wrap gap-1 text-sm" aria-label="Admin">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 ${
                    isActive
                      ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-slate-600 dark:text-slate-300">{admin.name}</span>
            <Badge tone={admin.role === "admin" ? "blue" : "gray"}>{admin.role}</Badge>
            <Button variant="ghost" size="sm" onClick={() => void logout()}>
              Log out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}

function Login() {
  const { login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    setPending(true);
    try {
      await login(field(f, "email"), field(f, "password"));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold">Admin sign in</h1>
        <p className="mt-1 mb-5 text-sm text-slate-500">
          Staff only. Shortening links needs no account.
        </p>
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <Input label="Email" name="email" type="email" autoComplete="username" required />
          <Input
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Signing in…" : "Sign in"}
          </Button>
        </form>
        <Link to="/" className="mt-4 block text-center text-xs text-slate-500 hover:underline">
          ← Back to shortener
        </Link>
      </Card>
    </div>
  );
}

/** FormData values can be Files; text inputs always give strings. */
const field = (f: FormData, name: string) => {
  const v = f.get(name);
  return typeof v === "string" ? v : "";
};
