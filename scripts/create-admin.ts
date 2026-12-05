/**
 * Creates an admin account (there's deliberately no public admin signup).
 *
 *   npm run admin:create -- --email you@example.com --name "Your Name" [--role viewer]
 *
 * The password comes from ADMIN_PASSWORD, or a strong one is generated and printed once.
 * Point DATABASE_URL at production to create the first admin after deploying.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/client.js";
import { ADMIN_ROLES, type AdminRole } from "../src/db/schema.js";
import { AdminAuthService } from "../src/services/admin-auth.js";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string", default: "Admin" },
    role: { type: "string", default: "admin" },
  },
});
if (!values.email) throw new Error("--email is required");
if (!ADMIN_ROLES.includes(values.role as AdminRole))
  throw new Error("--role must be admin or viewer");

const password = process.env.ADMIN_PASSWORD ?? randomBytes(18).toString("base64url");
if (password.length < 12) throw new Error("ADMIN_PASSWORD must be at least 12 characters");

const { db, close } = await createDatabase(loadConfig().DATABASE_URL);
try {
  const admin = await new AdminAuthService(db).createAdmin({
    email: values.email,
    name: values.name,
    password,
    role: values.role as AdminRole,
  });
  console.log(`Created ${admin.role} ${admin.email}`);
  if (!process.env.ADMIN_PASSWORD) console.log(`Password (shown once): ${password}`);
} finally {
  await close();
}
