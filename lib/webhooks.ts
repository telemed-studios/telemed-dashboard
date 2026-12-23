import { closeGet, Row } from "./close";
import { loadTypeInfo, mapActivity, mapLead } from "./close-map";
import { ghl, ghlLocation } from "./ghl";
import { kindOf, syncGhlCalls, syncGhlUsers } from "./sync-ghl";
import { supabase, upsertChunks } from "./supabase";

const db = () => supabase();
const fail = (what: string, error: { message: string } | null) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};

/** Store the raw event once. Returns false when the same event was already received (duplicate delivery). */
export async function recordEvent(source: "close" | "ghl", eventId: string, type: string, payload: unknown) {
  const { error } = await db().from("webhook_events").insert({ source, event_id: eventId, type, payload });
  if (!error) return true;
  if (error.code === "23505") return false;
  throw new Error(`webhook_events: ${error.message}`);
}

export async function finishEvent(source: string, eventId: string, error?: string) {
  await db()
    .from("webhook_events")
    .update({ processed_at: new Date().toISOString(), error: error ?? null })
    .eq("source", source)
    .eq("event_id", eventId);
}

/* ---------------- Close ---------------- */

async function ensureLead(leadId: string) {
  const { data } = await db().from("leads").select("close_lead_id").eq("close_lead_id", leadId).maybeSingle();
  if (data) return;
  const l = await closeGet<Row>(`/lead/${leadId}/`, { _fields: "id,display_name,status_label,date_created,contacts" });
  fail("lead", (await db().from("leads").upsert(mapLead(l), { onConflict: "close_lead_id" })).error);
}

export async function applyClose(ev: Row): Promise<string> {
  const { object_type: type, action } = ev;

  if (type === "activity.custom_activity") {
    if (action === "deleted") {
      fail("activity", (await db().from("activities").delete().eq("close_activity_id", ev.object_id)).error);
      return "activity deleted";
    }
    if (!ev.data || !ev.lead_id) return "no data";
    let types = await loadTypeInfo(10 * 60 * 1000);
    if (!types.has(ev.data.custom_activity_type_id)) types = await loadTypeInfo(0); // new type, refresh once
    const m = mapActivity(ev.data, types);
    if (!m) return "unknown activity type";
    await ensureLead(ev.lead_id);
    await upsertChunks("activities", [m.row], "close_activity_id");
    if (m.leadPatch) await upsertChunks("leads", [m.leadPatch], "close_lead_id");
    return `activity ${m.row.type_code} ${action}`;
  }

  if (type === "lead") {
    if (action === "deleted") {
      fail("lead", (await db().from("leads").delete().eq("close_lead_id", ev.object_id)).error);
      return "lead deleted";
    }
    if (action === "merged") {
      const src = ev.meta?.merge_source_lead_id as string | undefined;
      const dst = (ev.meta?.merge_destination_lead_id as string | undefined) ?? ev.lead_id;
      if (src && dst && src !== dst) {
        await ensureLead(dst);
        fail("merge activities", (await db().from("activities").update({ close_lead_id: dst }).eq("close_lead_id", src)).error);
        fail("merge calls", (await db().from("calls").update({ close_lead_id: dst }).eq("close_lead_id", src)).error);
        fail("merge delete", (await db().from("leads").delete().eq("close_lead_id", src)).error);
      }
      return "lead merged";
    }
    if (!ev.data) return "no data";
    fail("lead", (await db().from("leads").upsert(mapLead(ev.data), { onConflict: "close_lead_id" })).error);
    return `lead ${action}`;
  }

  if (type === "contact" && ev.lead_id) {
    // contact events carry only the contact; re-read the lead so phone and e-mail stay current
    const l = await closeGet<Row>(`/lead/${ev.lead_id}/`, { _fields: "id,display_name,status_label,date_created,contacts" });
    fail("lead", (await db().from("leads").upsert(mapLead(l), { onConflict: "close_lead_id" })).error);
    return "lead refreshed from contact";
  }

  if (type === "custom_activity_type") {
    await loadTypeInfo(0);
    return "field map refreshed";
  }

  if (type === "activity.call" && ev.data && ev.lead_id) {
    await ensureLead(ev.lead_id);
    await upsertChunks(
      "calls",
      [{ close_call_id: ev.data.id, close_lead_id: ev.lead_id, close_user_id: ev.data.user_id, direction: ev.data.direction, duration_seconds: ev.data.duration ?? 0, created_at: ev.data.date_created }],
      "close_call_id",
    );
    return `call ${action}`;
  }

  return `ignored ${type}.${action}`;
}

/* ---------------- GHL ---------------- */

let calCache: { at: number; byId: Map<string, Row> } | null = null;
async function calendar(id: string): Promise<Row | undefined> {
  if (!calCache || Date.now() - calCache.at > 10 * 60 * 1000 || !calCache.byId.has(id)) {
    const r = await ghl<{ calendars: Row[] }>(`/calendars/?locationId=${ghlLocation()}`);
    calCache = { at: Date.now(), byId: new Map((r.calendars ?? []).map((c) => [c.id, c])) };
  }
  return calCache.byId.get(id);
}

/** Returns a short note, and optionally a follow-up job to run after the response was sent. */
export async function applyGhl(body: Row): Promise<{ note: string; after?: () => Promise<unknown> }> {
  const type = String(body.type ?? "");

  if (type === "AppointmentCreate" || type === "AppointmentUpdate" || type === "AppointmentDelete") {
    const a = body.appointment as Row | undefined;
    if (!a?.id) return { note: "no appointment" };
    const cal = (await calendar(a.calendarId)) ?? {};
    const groupId = a.groupId ?? cal.groupId ?? null;
    await upsertChunks(
      "ghl_appointments",
      [
        {
          ghl_event_id: a.id,
          contact_id: a.contactId ?? null,
          calendar_id: a.calendarId,
          calendar_name: cal.name ?? null,
          group_id: groupId,
          kind: kindOf(groupId, cal.name ?? ""),
          status: a.appointmentStatus ?? a.status ?? null,
          assigned_user_id: a.assignedUserId ?? null,
          start_time: a.startTime,
          date_added: a.dateAdded ?? null,
          date_updated: a.dateUpdated ?? null,
          // trust the event name (the docs' Update/Delete examples carry a wrong type in the body)
          deleted: type === "AppointmentDelete",
          synced_at: new Date().toISOString(),
        },
      ],
      "ghl_event_id",
    );
    return { note: `${type} ${a.appointmentStatus ?? ""}`.trim() };
  }

  if (type === "RecordCreate" || type === "RecordUpdate" || type === "RecordDelete") {
    // The payload does not say which custom object it belongs to, so treat it as a signal and pull new calls.
    return { note: `${type}: pulling calls`, after: () => syncGhlCalls(Date.now() + 25000) };
  }

  if (type === "UserCreate" || type === "UserUpdate" || type === "UserDelete") {
    return { note: `${type}: refreshing users`, after: () => syncGhlUsers() };
  }

  return { note: `ignored ${type || "unknown"}` };
}
