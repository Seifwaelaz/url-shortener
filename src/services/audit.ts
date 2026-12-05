import { desc, eq, lt } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { adminUsers, auditLog } from "../db/schema.js";

export type AuditAction =
  | "admin.login"
  | "admin.logout"
  | "admin.create"
  | "admin.update"
  | "link.disable"
  | "link.enable"
  | "link.delete";

export class AuditLog {
  constructor(private readonly db: Database) {}

  async record(
    adminId: string | null,
    action: AuditAction,
    target?: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.db.insert(auditLog).values({ adminId, action, target, metadata });
  }

  /** Newest first, keyset-paginated by id (stable under concurrent inserts, unlike OFFSET). */
  async list(opts: { before?: number | undefined; limit?: number } = {}) {
    const limit = opts.limit ?? 50;
    const rows = await this.db
      .select({
        id: auditLog.id,
        action: auditLog.action,
        target: auditLog.target,
        metadata: auditLog.metadata,
        createdAt: auditLog.createdAt,
        adminEmail: adminUsers.email,
      })
      .from(auditLog)
      .leftJoin(adminUsers, eq(adminUsers.id, auditLog.adminId))
      .where(opts.before ? lt(auditLog.id, opts.before) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(limit + 1);
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
    };
  }
}
