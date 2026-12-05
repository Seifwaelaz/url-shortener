import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  date,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const links = pgTable(
  "links",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    code: text("code").notNull().unique(),
    url: text("url").notNull(),
    /** sha256 of the management token returned once at creation. */
    manageTokenHash: text("manage_token_hash").notNull(),
    /** Salted hash of the creator's IP: lets admins spot abuse without storing IPs. */
    creatorHash: text("creator_hash"),
    /** Denormalized total, advanced by the analytics flush. */
    clickCount: bigint("click_count", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Set by an admin to take a link down (spam, phishing, ...). */
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [
    index("links_expires_at_idx").on(t.expiresAt),
    index("links_creator_hash_idx").on(t.creatorHash),
    index("links_click_count_idx").on(t.clickCount.desc()),
  ],
);

/** Clicks aggregated per link per UTC day: one row per (link, day), not per click. */
export const dailyClicks = pgTable(
  "daily_clicks",
  {
    linkId: bigint("link_id", { mode: "number" })
      .notNull()
      .references(() => links.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    count: bigint("count", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day] })],
);

export const ADMIN_ROLES = ["admin", "viewer"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
export const adminRole = pgEnum("admin_role", ADMIN_ROLES);

/** Only staff have accounts; people shortening links are anonymous guests. */
export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: adminRole("role").notNull().default("viewer"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("admin_users_email_lower_idx").on(sql`lower(${t.email})`)],
);

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: text("id").primaryKey(), // sha256(token)
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("admin_sessions_admin_idx").on(t.adminId)],
);

/** Append-only record of every admin action. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    adminId: uuid("admin_id").references(() => adminUsers.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    target: text("target"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt.desc())],
);

export type Link = typeof links.$inferSelect;
export type AdminUser = typeof adminUsers.$inferSelect;
