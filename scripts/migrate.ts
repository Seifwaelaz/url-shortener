/** Applies pending migrations from ./drizzle to DATABASE_URL (run by the deploy pipeline). */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const url = process.env.DATABASE_URL;
if (!url || url.startsWith("pglite://")) {
  console.log("DATABASE_URL is not a Postgres URL; PGlite migrates itself. Nothing to do.");
} else {
  const client = postgres(url, { max: 1 });
  try {
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    console.log("Migrations applied.");
  } finally {
    await client.end();
  }
}
