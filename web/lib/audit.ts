import "server-only";
import { getAdminSupabase } from "@/lib/supabase/admin";

/** Append-only audit trail (section 6.6). Failures are logged, never silent. */
export async function writeAudit(entry: {
  actorId: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}) {
  const { error } = await getAdminSupabase().from("audit_log").insert({
    actor_id: entry.actorId,
    action: entry.action,
    entity: entry.entity,
    entity_id: entry.entityId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
  if (error) console.error("[audit] failed to write", entry.action, error.message);
}
