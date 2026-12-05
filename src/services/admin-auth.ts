import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { adminSessions, adminUsers, type AdminRole } from "../db/schema.js";
import { generateToken, hashToken } from "../lib/codes.js";
import { hashPassword, verifyPassword } from "../lib/password.js";

export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h: short-lived for privileged accounts

export type AdminIdentity = { id: string; email: string; name: string; role: AdminRole };

export class EmailTakenError extends Error {
  constructor() {
    super("An admin with this email already exists");
  }
}

const identityColumns = {
  id: adminUsers.id,
  email: adminUsers.email,
  name: adminUsers.name,
  role: adminUsers.role,
};

let dummyHash: Promise<string> | undefined;

export class AdminAuthService {
  constructor(private readonly db: Database) {}

  async createAdmin(input: {
    email: string;
    name: string;
    password: string;
    role: AdminRole;
  }): Promise<AdminIdentity> {
    try {
      const [row] = await this.db
        .insert(adminUsers)
        .values({
          email: input.email.trim().toLowerCase(),
          name: input.name.trim(),
          passwordHash: await hashPassword(input.password),
          role: input.role,
        })
        .returning(identityColumns);
      return row!;
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if ((e.code ?? e.cause?.code) === "23505") throw new EmailTakenError();
      throw err;
    }
  }

  /** Returns the admin when credentials match and the account is enabled. */
  async verifyCredentials(email: string, password: string): Promise<AdminIdentity | null> {
    const [row] = await this.db
      .select()
      .from(adminUsers)
      .where(eq(sql`lower(${adminUsers.email})`, email.trim().toLowerCase()))
      .limit(1);
    if (!row) {
      // Same work as a real check, so timing doesn't reveal which emails exist.
      dummyHash ??= hashPassword("timing-equalizer");
      await verifyPassword(password, await dummyHash);
      return null;
    }
    const ok = await verifyPassword(password, row.passwordHash);
    if (!ok || row.disabledAt) return null;
    return { id: row.id, email: row.email, name: row.name, role: row.role };
  }

  async createSession(adminId: string): Promise<{ token: string; expiresAt: Date }> {
    const token = generateToken();
    const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);
    await this.db.insert(adminSessions).values({ id: hashToken(token), adminId, expiresAt });
    await this.db
      .update(adminUsers)
      .set({ lastLoginAt: new Date() })
      .where(eq(adminUsers.id, adminId));
    return { token, expiresAt };
  }

  /** Disabled admins lose access immediately, even with a live session. */
  async getBySessionToken(token: string): Promise<AdminIdentity | null> {
    const [row] = await this.db
      .select(identityColumns)
      .from(adminSessions)
      .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.adminId))
      .where(
        and(
          eq(adminSessions.id, hashToken(token)),
          gt(adminSessions.expiresAt, sql`now()`),
          isNull(adminUsers.disabledAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async deleteSession(token: string): Promise<void> {
    await this.db.delete(adminSessions).where(eq(adminSessions.id, hashToken(token)));
  }

  async listAdmins() {
    return this.db
      .select({
        ...identityColumns,
        disabledAt: adminUsers.disabledAt,
        lastLoginAt: adminUsers.lastLoginAt,
        createdAt: adminUsers.createdAt,
      })
      .from(adminUsers)
      .orderBy(asc(adminUsers.createdAt));
  }

  async updateAdmin(
    id: string,
    patch: { role?: AdminRole | undefined; disabled?: boolean | undefined },
  ): Promise<AdminIdentity | null> {
    const set: Partial<typeof adminUsers.$inferInsert> = {};
    if (patch.role) set.role = patch.role;
    if (patch.disabled !== undefined) set.disabledAt = patch.disabled ? new Date() : null;
    const [row] = await this.db
      .update(adminUsers)
      .set(set)
      .where(eq(adminUsers.id, id))
      .returning(identityColumns);
    // Disabling revokes every session for that admin.
    if (row && patch.disabled)
      await this.db.delete(adminSessions).where(eq(adminSessions.adminId, id));
    return row ?? null;
  }

  async countAdmins(): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)` })
      .from(adminUsers)
      .where(and(eq(adminUsers.role, "admin"), isNull(adminUsers.disabledAt)));
    return Number(row?.n ?? 0);
  }
}
