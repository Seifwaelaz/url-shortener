import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

export const redirectRoutes: FastifyPluginAsyncZod = async (app) => {
  const { links, analytics, events, background } = app.services;

  app.get(
    "/:code",
    { schema: { params: z.object({ code: z.string().min(1).max(64) }) } },
    async (req, reply) => {
      const result = await links.resolve(req.params.code);
      // Exposed so the cache's effect is observable (and benchmarkable).
      void reply.header("X-Cache", result.cache);

      if (result.status === "not_found") {
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Unknown link" } });
      }
      if (result.status === "expired") {
        return reply.status(410).send({ error: { code: "EXPIRED", message: "Link has expired" } });
      }
      if (result.status === "disabled") {
        return reply
          .status(410)
          .send({ error: { code: "DISABLED", message: "This link was disabled by a moderator" } });
      }

      const { id } = result.link;
      const click = {
        code: req.params.code,
        linkId: id,
        cache: result.cache,
        country: headerString(req.headers["x-vercel-ip-country"]),
        referrer: referrerHost(req.headers.referer),
        at: Date.now(),
      };
      // Count the click and publish it to the live feed after the response is
      // sent: zero added latency on the redirect.
      background.run(() => Promise.all([analytics.recordClick(id), events.publishClick(click)]));

      // 302 (not 301): browsers cache 301s forever, so later clicks would never reach
      // us (no analytics) and deleting or expiring a link wouldn't take effect.
      return reply
        .header("Cache-Control", "private, no-store")
        .header("Referrer-Policy", "no-referrer")
        .redirect(result.link.url, 302);
    },
  );
};

const headerString = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/** Only the referrer's host is kept: full referrer URLs can contain private data. */
function referrerHost(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).host || null;
  } catch {
    return null;
  }
}
