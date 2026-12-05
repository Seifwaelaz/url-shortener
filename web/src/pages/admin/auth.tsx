import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type Admin } from "../../lib/api";

type AuthState = {
  admin: Admin | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<{ admin: Admin }>("/api/admin/me")
      .then((r) => setAdmin(r.admin))
      .catch((err: unknown) => {
        if (!(err instanceof ApiError && err.status === 401)) console.error(err);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ admin: Admin }>("/api/admin/auth/login", {
      method: "POST",
      body: { email, password },
    });
    setAdmin(r.admin);
  }, []);

  const logout = useCallback(async () => {
    await api("/api/admin/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null);
  }, []);

  return <AuthContext value={{ admin, loading, login, logout }}>{children}</AuthContext>;
}

export function useAuth(): AuthState {
  const ctx = use(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

/** Viewers see read-only UIs; only admins get mutation controls. */
export const useCanEdit = () => useAuth().admin?.role === "admin";
