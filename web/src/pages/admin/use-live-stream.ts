import { useEffect, useState } from "react";
import type { ClickEvent, RequestEvent } from "../../lib/api";

const KEEP = 300;

export type LiveState = {
  status: "connecting" | "live" | "reconnecting";
  clicks: ClickEvent[]; // newest first
  requests: RequestEvent[]; // newest first
};

/**
 * Subscribes to the admin SSE feed. EventSource reconnects by itself and sends
 * Last-Event-ID, and the server resumes from that position in the Redis streams,
 * so a dropped connection (Vercel caps function duration) loses nothing.
 */
export function useLiveStream(): LiveState {
  const [state, setState] = useState<LiveState>({ status: "connecting", clicks: [], requests: [] });

  useEffect(() => {
    const es = new EventSource("/api/admin/stream");
    es.onopen = () => setState((s) => ({ ...s, status: "live" }));
    es.onerror = () => setState((s) => ({ ...s, status: "reconnecting" }));

    es.addEventListener("snapshot", (e) => {
      const data = JSON.parse((e as MessageEvent<string>).data) as {
        clicks: ClickEvent[];
        requests: RequestEvent[];
      };
      setState({
        status: "live",
        clicks: data.clicks.reverse(),
        requests: data.requests.reverse(),
      });
    });
    es.addEventListener("click", (e) => {
      const click = JSON.parse((e as MessageEvent<string>).data) as ClickEvent;
      setState((s) => ({ ...s, clicks: [click, ...s.clicks].slice(0, KEEP) }));
    });
    es.addEventListener("request", (e) => {
      const req = JSON.parse((e as MessageEvent<string>).data) as RequestEvent;
      setState((s) => ({ ...s, requests: [req, ...s.requests].slice(0, KEEP) }));
    });
    return () => es.close();
  }, []);

  return state;
}

/** Re-render every `ms` so time-window metrics stay current with no new events. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
