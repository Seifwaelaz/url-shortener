import { mkdirSync } from "node:fs";
import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.js";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export type DatabaseHandle = { db: Database; close: () => Promise<void> };

const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle");

/**
 * - `postgres://…`   → postgres-js (production: Neon; CI: postgres:17 container)
 * - `pglite://memory` → in-memory PGlite (tests)
 * - `pglite://<dir>`  → file-backed PGlite (zero-setup local dev)
 * PGlite is migrated automatically; real Postgres is migrated by `npm run db:migrate`.
 */
export async function createDatabase(url: string): Promise<DatabaseHandle> {
  if (url.startsWith("pglite://")) {
    const target = url.slice("pglite://".length);
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    if (target !== "memory") mkdirSync(target, { recursive: true }); // PGlite won't create parents
    const client = target === "memory" ? new PGlite() : new PGlite(target);
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    return { db: db as unknown as Database, close: () => client.close() };
  }

  const { default: postgres } = await import("postgres");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  // `prepare: false` keeps us compatible with transaction-mode poolers (Neon/PgBouncer).
  const client = postgres(url, { prepare: false, max: 10 });
  return {
    db: drizzle(client, { schema }) as unknown as Database,
    close: () => client.end(),
  };
}
