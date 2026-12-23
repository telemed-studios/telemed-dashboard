import { closeAll, closeGet, Row } from "./close";
import { fetchAll, supabase, upsertChunks } from "./supabase";
import { loadTypeInfo, mapActivity, mapLead } from "./close-map";


export async function syncClose(opts: { full?: boolean } = {}) {
  const db = supabase();
  const started = new Date();
  const result: Record<string, number> = {};

  // 1. Users
  const users = await closeAll("/user/");
  await upsertChunks(
    "crm_users",
    users.map((u) => ({
      close_user_id: u.id,
      name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email,
      email: u.email,
      updated_at: new Date().toISOString(),
    })),
    "close_user_id",
  );
  result.users = users.length;

  // 2. Leads. Full run reads everything; a normal run lists ids only (cheap) and loads the leads that are not stored yet.
  const known = new Set((await fetchAll<{ close_lead_id: string }>("leads", "close_lead_id")).map((l) => l.close_lead_id));
  let leads: Row[];
  if (opts.full || known.size === 0) {
    leads = await closeAll("/lead/", { _fields: "id,display_name,status_label,date_created,contacts" });
  } else {
    const ids = await closeAll("/lead/", { _fields: "id" });
    const fresh = ids.map((l) => l.id as string).filter((id) => !known.has(id));
    leads = [];
    for (const id of fresh) leads.push(await closeGet<Row>(`/lead/${id}/`, { _fields: "id,display_name,status_label,date_created,contacts" }));
  }
  await upsertChunks("leads", leads.map(mapLead), "close_lead_id");
  const leadIds = new Set<string>([...known, ...leads.map((l) => l.id as string)]);
  result.leads = leads.length;

  // 3. Custom activity types -> field ids by name
  const typeInfo = await loadTypeInfo();

  // 4. Activities (incremental with 1 day overlap; upsert is idempotent)
  const { data: state } = await db.from("sync_state").select("last_synced_at").eq("source", "close_activities").maybeSingle();
  const since =
    !opts.full && state?.last_synced_at
      ? new Date(new Date(state.last_synced_at).getTime() - 3 * 24 * 3600 * 1000).toISOString()
      : undefined;

  const acts = await closeAll("/activity/custom/", { date_created__gt: since });
  const actRows: object[] = [];
  const leadPatch = new Map<string, Row>();
  const setters = new Set<string>();
  const closers = new Set<string>();
  for (const a of acts) {
    if (!leadIds.has(a.lead_id)) continue;
    const m = mapActivity(a, typeInfo);
    if (!m) continue;
    if (m.setter) setters.add(m.setter);
    if (m.closer) closers.add(m.closer);
    actRows.push(m.row);
    if (m.leadPatch) leadPatch.set(a.lead_id, m.leadPatch);
  }
  await upsertChunks("activities", actRows, "close_activity_id");
  if (leadPatch.size) await upsertChunks("leads", [...leadPatch.values()], "close_lead_id");
  result.activities = actRows.length;

  // Roles for reps, derived from which owner field they appear in
  for (const [ids, role] of [[setters, "setter"], [closers, "closer"]] as const) {
    if (ids.size) await db.from("crm_users").update({ role }).in("close_user_id", [...ids]).eq("role", "other");
  }

  // 5. Calls
  const callsSince = since;
  const calls = await closeAll("/activity/call/", { date_created__gt: callsSince });
  const callRows = calls
    .filter((c) => leadIds.has(c.lead_id))
    .map((c) => ({
      close_call_id: c.id,
      close_lead_id: c.lead_id,
      close_user_id: c.user_id,
      direction: c.direction,
      duration_seconds: c.duration ?? 0,
      created_at: c.date_created,
    }));
  await upsertChunks("calls", callRows, "close_call_id");
  result.calls = callRows.length;

  const { error } = await db
    .from("sync_state")
    .upsert({ source: "close_activities", last_synced_at: started.toISOString(), last_error: null, updated_at: new Date().toISOString() });
  if (error) throw new Error(`sync_state: ${error.message}`);

  return { ...result, since: since ?? "full" };
}
