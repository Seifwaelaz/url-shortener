/** Typed fetch wrapper. Every API error has the shape { error: { code, message, details? } }. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: {
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as {
    error?: { code: string; message: string; details?: { path: string; message: string }[] };
  } | null;
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, e?.code ?? "UNKNOWN", e?.message ?? res.statusText, e?.details);
  }
  return data as T;
}

/** First human-readable message from an error (field details win). */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.details[0]?.message ?? err.message;
  return err instanceof Error ? err.message : "Something went wrong";
}

// ---- shared response types ---------------------------------------------------

export type CreatedLink = {
  code: string;
  shortUrl: string;
  url: string;
  expiresAt: string | null;
  manageToken: string;
};

export type LinkStats = {
  code: string;
  url: string;
  createdAt: string;
  expiresAt: string | null;
  totalClicks: number;
  daily: { day: string; count: number }[];
};

export type AdminRole = "admin" | "viewer";
export type Admin = { id: string; email: string; name: string; role: AdminRole };

export type ClickEvent = {
  code: string;
  linkId: number;
  cache: string;
  country: string | null;
  referrer: string | null;
  at: number;
};

export type RequestEvent = {
  method: string;
  path: string;
  status: number;
  ms: number;
  cache: string | null;
  at: number;
};

export type AdminLink = {
  id: number;
  code: string;
  url: string;
  clickCount: number;
  creatorHash: string | null;
  createdAt: string;
  expiresAt: string | null;
  disabledAt: string | null;
};

export type Page<T> = { items: T[]; nextCursor: number | null };
