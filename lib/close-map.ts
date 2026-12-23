import { closeAll, Row } from "./close";

// Shared by the pull sync and the webhook handler, so both paths write identical rows.

export const str = (v: unknown): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (Array.isArray(v)) return v.length ? v.join(", ") : null;
  return String(v);
};
const day = (v: unknown): string | null => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : null);
const num = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number(v));

export const testLeadIds = () =>
  new Set((process.env.TEST_LEAD_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean));

type Fields = Map<string, string>; // lowercased field name -> field id
export type TypeInfo = Map<string, { code: string; name: string; fields: Fields }>;

let cache: { at: number; info: TypeInfo } | null = null;

export async function loadTypeInfo(maxAgeMs = 0): Promise<TypeInfo> {
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.info;
  const types = await closeAll("/custom_activity/");
  const info: TypeInfo = new Map();
  for (const t of types) {
    const code = String(t.name).slice(0, 2);
    if (!/^\d\d$/.test(code)) continue;
    info.set(t.id, { code, name: t.name, fields: new Map((t.fields as Row[]).map((f) => [String(f.name).toLowerCase(), f.id as string])) });
  }
  cache = { at: Date.now(), info };
  return info;
}

export function mapActivity(a: Row, types: TypeInfo) {
  const info = types.get(a.custom_activity_type_id);
  if (!info) return null;
  const get = (name: string) => {
    const id = info.fields.get(name.toLowerCase());
    return id ? (a[`custom.${id}`] ?? a.custom?.[id]) : undefined;
  };
  const setter = str(get("setter lead owner"));
  const closer = str(get("closer lead owner"));
  const row = {
    close_activity_id: a.id,
    close_lead_id: a.lead_id,
    type_code: info.code,
    activity_type_id: a.custom_activity_type_id,
    activity_type: str(get("activity type")),
    outcome: str(get("outcome")),
    reason: str(get("reason")),
    rescheduled: info.fields.has("rescheduled") ? get("rescheduled") === "Yes" : null,
    offer_made: info.fields.has("was an offer made?") ? get("was an offer made?") === "Yes" : null,
    date_booked: day(get("date booked")),
    date_of_call: day(get("date of call")),
    event_date: day(get("date")),
    contract_type: str(get("contract type")),
    initial_payment: num(get("initial payment")),
    package_total_fee: num(get("package total fee")),
    objections: str(get("objection(s)")),
    setter_user_id: setter,
    closer_user_id: closer,
    created_at: a.date_created,
    raw: a,
  };
  const leadPatch =
    info.code === "01"
      ? {
          close_lead_id: a.lead_id,
          funnel: str(get("funnel")),
          application_score: str(get("application score")),
          source_utm: str(get("source utm")),
        }
      : null;
  return { row, leadPatch, setter, closer };
}

export function mapLead(l: Row) {
  return {
    close_lead_id: l.id,
    name: l.display_name,
    email: l.contacts?.[0]?.emails?.[0]?.email ?? null,
    phone: l.contacts?.[0]?.phones?.[0]?.phone ?? null,
    status: l.status_label,
    is_test: testLeadIds().has(l.id),
    created_at: l.date_created,
    updated_at: new Date().toISOString(),
  };
}
