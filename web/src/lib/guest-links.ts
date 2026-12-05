import { useCallback, useSyncExternalStore } from "react";
import type { CreatedLink } from "./api";

/**
 * Guests have no account, so the links they create (and their manage tokens) are
 * remembered in this browser only. The token is what authorizes stats and delete.
 */
export type GuestLink = CreatedLink & { createdAt: string };

const KEY = "shortly:links:v1";
const listeners = new Set<() => void>();
let cache: GuestLink[] | null = null;

function read(): GuestLink[] {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) ?? "[]") as GuestLink[];
  } catch {
    cache = [];
  }
  return cache;
}

function write(links: GuestLink[]) {
  cache = links;
  try {
    localStorage.setItem(KEY, JSON.stringify(links));
  } catch {
    // Storage full or blocked: keep the in-memory copy for this session.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  // Keep tabs in sync.
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      cache = null;
      l();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
};

export function useGuestLinks() {
  const links = useSyncExternalStore(subscribe, read, () => []);
  const add = useCallback((link: CreatedLink) => {
    write([{ ...link, createdAt: new Date().toISOString() }, ...read()].slice(0, 100));
  }, []);
  const remove = useCallback((code: string) => write(read().filter((l) => l.code !== code)), []);
  return { links, add, remove };
}
