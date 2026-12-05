import type { FastifyReply, FastifyRequest } from "fastify";

export type SseEvent = { id?: string; event: string; data: unknown };

/**
 * Server-Sent Events over a hijacked Fastify reply.
 *
 * SSE fits a dashboard better than WebSockets here: data only flows server→client,
 * it's plain HTTP (works through proxies and serverless platforms), and the browser's
 * EventSource reconnects automatically and sends `Last-Event-ID`, which callers use
 * to resume exactly where the previous connection stopped.
 *
 * `poll` is called every `intervalMs` and returns events to send. The stream closes
 * after `maxMs` (serverless functions have a max duration); clients reconnect.
 */
export async function streamSse(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: {
    initial: () => Promise<SseEvent[]>;
    poll: () => Promise<SseEvent[]>;
    intervalMs?: number;
    maxMs: number;
  },
): Promise<void> {
  const interval = opts.intervalMs ?? 1_000;
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // disable proxy buffering (nginx & co.)
  });

  let closed = false;
  req.raw.on("close", () => {
    closed = true;
  });
  const send = (events: SseEvent[]) => {
    for (const e of events) {
      if (e.id) res.write(`id: ${e.id}\n`);
      res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    }
  };

  res.write("retry: 2000\n\n"); // reconnect delay hint for EventSource
  const deadline = Date.now() + opts.maxMs;
  try {
    send(await opts.initial());
    let ticks = 0;
    while (!closed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, interval));
      if (closed) break;
      send(await opts.poll());
      if (++ticks % 15 === 0) res.write(": keepalive\n\n"); // comment line keeps proxies from timing out
    }
  } catch (err) {
    req.log.error({ err }, "sse stream failed");
  } finally {
    res.end();
  }
}
