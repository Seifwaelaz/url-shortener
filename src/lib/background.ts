import { waitUntil } from "@vercel/functions";

type Logger = { error: (obj: unknown, msg?: string) => void };

/**
 * Runs work after the response has been sent (e.g. recording a click), so it
 * never adds latency to a redirect. On Vercel, `waitUntil` keeps the function
 * alive until the work finishes; elsewhere it's a no-op and the Node process
 * simply keeps running. `drain()` lets tests and graceful shutdown wait for it.
 */
export class BackgroundTasks {
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly log: Logger) {}

  run(task: () => Promise<unknown>): void {
    const p: Promise<void> = task()
      .then(() => undefined)
      .catch((err: unknown) => this.log.error({ err }, "background task failed"))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
    waitUntil(p);
  }

  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }
}
