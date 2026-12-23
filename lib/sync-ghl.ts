import { ghl, ghlLocation, GRow } from "./ghl";
import { supabase, upsertChunks } from "./supabase";

const HISTORY_START = () => process.env.GHL_HISTORY_START || "2025-06-01";
const GROUP_INTROS = "V57JwF17Y82RDKXrC6hr"; // "TS | Intros"  -> discovery
const GROUP_DEMOS = "lAqeSw9opMe3YE9eEB2V"; // "TS | Demos"   -> consultation

type State = { cursor: string | null; last_synced_at: string | null };

export async function getState(source: string): Promise<State> {
  const { data } = await supabase().from("sync_state").select("cursor,last_synced_at").eq("source", source).maybeSingle();
  return { cursor: data?.cursor ?? null, last_synced_at: data?.last_synced_at ?? null };
}
export async function setState(source: string, patch: { cursor?: string | null; last_synced_at?: string; last_error?: string | null }) {
  const { error } = await supabase()
    .from("sync_state")
    .upsert({ source, ...patch, updated_at: new Date().toISOString() });
  if (error) throw new Error(`sync_state: ${error.message}`);
}

export const kindOf = (groupId: string | null | undefined, name: string): "discovery" | "consultation" | "followup" | "other" => {
  if (/fup/i.test(name)) return "followup";
  if (groupId === GROUP_INTROS) return "discovery";
  if (groupId === GROUP_DEMOS) return "consultation";
  return "other";
};

export async function syncGhlUsers() {
  const r = await ghl<{ users: GRow[] }>(`/users/?locationId=${ghlLocation()}`);
  const rows = (r.users ?? []).map((u) => ({
    ghl_user_id: u.id,
    name: u.name ?? [u.firstName, u.lastName].filter(Boolean).join(" "),
    email: u.email ?? null,
    updated_at: new Date().toISOString(),
  }));
  await upsertChunks("ghl_users", rows, "ghl_user_id");
  return rows.length;
}

// Matches the Close test leads to GHL contacts so they can be excluded from GHL numbers.
export async function linkTestContacts() {
  const db = supabase();
  const { data: tests } = await db.from("leads").select("close_lead_id,email,phone").eq("is_test", true);
  let linked = 0;
  for (const t of tests ?? []) {
    const q = t.email || t.phone;
    if (!q) continue;
    const r = await ghl<{ contacts: GRow[] }>(`/contacts/?locationId=${ghlLocation()}&query=${encodeURIComponent(q)}&limit=5`);
    const c = r.contacts?.[0];
    if (c) {
      await db.from("leads").update({ ghl_contact_id: c.id }).eq("close_lead_id", t.close_lead_id);
      linked++;
    }
  }
  return linked;
}

const monthsBetween = (fromIso: string, to: Date) => {
  const out: { start: number; end: number }[] = [];
  const d = new Date(fromIso + "T00:00:00Z");
  while (d < to) {
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    out.push({ start: d.getTime(), end: next.getTime() });
    d.setTime(next.getTime());
  }
  return out;
};

async function fetchEvents(cal: GRow, start: number, end: number) {
  const r = await ghl<{ events: GRow[] }>(
    `/calendars/events?locationId=${ghlLocation()}&calendarId=${cal.id}&startTime=${start}&endTime=${end}`,
  );
  return (r.events ?? []).map((e) => ({
    ghl_event_id: e.id,
    contact_id: e.contactId ?? null,
    calendar_id: cal.id,
    calendar_name: cal.name,
    group_id: cal.groupId ?? null,
    kind: kindOf(cal.groupId, cal.name),
    status: e.appointmentStatus ?? e.status ?? null,
    assigned_user_id: e.assignedUserId ?? null,
    start_time: e.startTime,
    date_added: e.dateAdded ?? null,
    date_updated: e.dateUpdated ?? null,
    deleted: !!e.deleted,
    synced_at: new Date().toISOString(),
  }));
}

/** Recent window is refreshed every run. History is walked calendar x month with a cursor until the deadline. */
export async function syncGhlAppointments(deadline: number, recentDaysBack = 45) {
  const cals = ((await ghl<{ calendars: GRow[] }>(`/calendars/?locationId=${ghlLocation()}`)).calendars ?? []) as GRow[];
  let total = 0;

  // 1. refresh recent: 45 days back, 120 days ahead
  const now = Date.now();
  for (const cal of cals) {
    const rows = await fetchEvents(cal, now - recentDaysBack * 86400000, now + 120 * 86400000);
    await upsertChunks("ghl_appointments", rows, "ghl_event_id");
    total += rows.length;
  }

  // 2. backfill history with cursor (calendar index, month index)
  const months = monthsBetween(HISTORY_START(), new Date(now - 45 * 86400000));
  const st = await getState("ghl_appointments_backfill");
  let [ci, mi] = st.cursor ? (JSON.parse(st.cursor) as [number, number]) : [0, 0];
  let done = false;
  while (ci < cals.length) {
    if (Date.now() > deadline) break;
    const rows = await fetchEvents(cals[ci], months[mi].start, months[mi].end);
    await upsertChunks("ghl_appointments", rows, "ghl_event_id");
    total += rows.length;
    mi++;
    if (mi >= months.length) {
      mi = 0;
      ci++;
    }
  }
  if (ci >= cals.length) {
    done = true;
    ci = cals.length;
  }
  await setState("ghl_appointments_backfill", { cursor: JSON.stringify([ci, mi]), last_synced_at: new Date().toISOString(), last_error: null });
  return { appointments: total, backfillDone: done, calendars: cals.length };
}

/** Calls come newest first. Backfill walks older with searchAfter until empty; afterwards each run reads from the top and stops at the first record already stored. */
export async function syncGhlCalls(deadline: number) {
  const st = await getState('ghl_calls');
  const prev = st.cursor ? (JSON.parse(st.cursor) as { after: unknown[] | null; done?: boolean }) : { after: null, done: false };
  const { data: mx } = await supabase().from('ghl_calls').select('created_at').order('created_at', { ascending: false }).limit(1);
  const maxCreated = mx?.[0]?.created_at ? new Date(mx[0].created_at).getTime() : 0;
  const incremental = !!prev.done;
  let after: unknown[] | null = incremental ? null : prev.after;
  let done = incremental;
  let total = 0;
  for (;;) {
    if (Date.now() > deadline) break;
    const body: Record<string, unknown> = { locationId: ghlLocation(), pageLimit: 500, query: '' };
    if (after) body.searchAfter = after;
    else body.page = 1;
    const r = await ghl<{ records: GRow[] }>('/objects/custom_objects.calls/records/search', { method: 'POST', body });
    let recs = r.records ?? [];
    if (!recs.length) {
      done = true;
      break;
    }
    let reachedKnown = false;
    if (incremental) {
      const fresh = recs.filter((x) => new Date(x.createdAt).getTime() > maxCreated);
      reachedKnown = fresh.length < recs.length;
      recs = fresh;
    }
    const rows = recs.map((x) => {
      const p = x.properties ?? {};
      const rel = (x.relations ?? []).find((q: GRow) => q.objectKey === 'contact');
      return {
        ghl_record_id: x.id,
        contact_id: rel?.recordId ?? null,
        direction: String(p.call_direction ?? p.call_type ?? '').toLowerCase() || null,
        duration_seconds: Number(p.duration_seconds ?? 0) || 0,
        to_number: p.to_number ?? null,
        from_number: p.from_number ?? null,
        outcome: p.call_outcome ?? null,
        disposition: p.disposition ?? null,
        call_date: typeof p.call_timestamp === 'string' ? p.call_timestamp.slice(0, 10) : null,
        created_at: x.createdAt ?? null,
      };
    });
    await upsertChunks('ghl_calls', rows, 'ghl_record_id');
    total += rows.length;
    if (reachedKnown) break;
    const last = r.records[r.records.length - 1];
    after = last.searchAfter ?? null;
    if (!incremental) await setState('ghl_calls', { cursor: JSON.stringify({ after, done: false }), last_synced_at: new Date().toISOString(), last_error: null });
    if (!after || r.records.length < 500) {
      done = true;
      break;
    }
  }
  await setState('ghl_calls', { cursor: JSON.stringify({ after: null, done }), last_synced_at: new Date().toISOString(), last_error: null });
  return { calls: total };
}


// Custom field ids on GHL contacts (from ghl_custom_fields_2026-12-02.tsv)
const CF = {
  appointmentOutcome: 'QeEjyGv5yR4H9EYFLLWL',
  whoClosed: 'IwDeSsUCmO3dlpkasWuC',
  setter: '9LZKUtw4lEsqCmGfFhQv',
  closeLeadId: 'dZGBNDS0NZmiTmOvDjIm',
};
const PIPELINE = () => process.env.GHL_PIPELINE_ID || 'NyxhdemkVQhTu3tQfreM'; // "Telemed Studios"
const relPath = (u: string) => u.replace('https://services.leadconnectorhq.com', '').replace('http://services.leadconnectorhq.com', '');

type Scan = { url: string | null; completedAt: string | null };
export const readScan = async (source: string): Promise<Scan> => {
  const st = await getState(source);
  try {
    return st.cursor ? (JSON.parse(st.cursor) as Scan) : { url: null, completedAt: null };
  } catch {
    return { url: null, completedAt: null };
  }
};

/** Walks a paged list with a stored cursor. A finished scan is not restarted before restartAfterMs. */
async function scan(source: string, firstUrl: string, restartAfterMs: number, deadline: number, key: string, onPage: (items: GRow[]) => Promise<void>) {
  const st = await readScan(source);
  let url = st.url;
  if (!url) {
    if (st.completedAt && Date.now() - +new Date(st.completedAt) < restartAfterMs) return { skipped: true, rows: 0 };
    url = firstUrl;
  }
  let rows = 0;
  let completedAt = st.completedAt;
  while (url) {
    if (Date.now() > deadline) break;
    const r: GRow = await ghl<GRow>(url as string);
    const items = (r[key] ?? []) as GRow[];
    await onPage(items);
    rows += items.length;
    const next: string | undefined = r.meta?.nextPageUrl;
    url = next && items.length ? relPath(next) : null;
    if (!url) completedAt = new Date().toISOString();
    await setState(source, { cursor: JSON.stringify({ url, completedAt }), last_synced_at: new Date().toISOString(), last_error: null });
  }
  return { skipped: false, rows, done: !url };
}

const contactRows = (items: GRow[]) => {
  const cf = (c: GRow, id: string) => (c.customFields ?? []).find((x: GRow) => x.id === id)?.value;
  const text = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v));
  return items.map((c) => ({
    contact_id: c.id,
    name: c.contactName ?? ([c.firstName, c.lastName].filter(Boolean).join(' ') || null),
    email: c.email ?? null,
    phone: c.phone ?? null,
    source: c.source ?? null,
    assigned_to: c.assignedTo ?? null,
    date_added: c.dateAdded ?? null,
    appointment_outcome: text(cf(c, CF.appointmentOutcome)),
    who_closed: text(cf(c, CF.whoClosed)),
    setter_text: text(cf(c, CF.setter)),
    close_lead_id: text(cf(c, CF.closeLeadId)),
    synced_at: new Date().toISOString(),
  }));
};

export async function syncGhlContacts(deadline: number) {
  const r = await scan('ghl_contacts', `/contacts/?locationId=${ghlLocation()}&limit=100`, 6 * 3600 * 1000, deadline, 'contacts', async (items) => {
    await upsertChunks('ghl_contacts', contactRows(items), 'contact_id');
  });
  return { contactsRows: r.rows, contactsDone: r.skipped ? true : r.done };
}

/** Incremental: contacts newest-changed first, stops at the last change already stored. Needs one finished full scan first. */
export async function syncGhlContactsRecent(deadline: number) {
  const full = await readScan('ghl_contacts');
  const st = await getState('ghl_contacts_recent');
  let watermark: string | null = null;
  try {
    watermark = st.cursor ? (JSON.parse(st.cursor) as { watermark: string }).watermark : null;
  } catch {}
  if (!watermark) {
    if (!full.completedAt) return { done: (await syncGhlContacts(deadline)).contactsDone as boolean, rows: 0 }; // first full pass
    watermark = new Date(+new Date(full.completedAt) - 3600 * 1000).toISOString();
  }
  const floor = +new Date(watermark) - 10 * 60 * 1000; // overlap
  let after: unknown[] | null = null;
  let newest: string | null = null;
  let rows = 0;
  for (;;) {
    if (Date.now() > deadline) return { done: false, rows };
    const body: Record<string, unknown> = { locationId: ghlLocation(), pageLimit: 100, sort: [{ field: 'dateUpdated', direction: 'desc' }] };
    if (after) body.searchAfter = after;
    const r: GRow = await ghl<GRow>('/contacts/search', { method: 'POST', body });
    const items = (r.contacts ?? []) as GRow[];
    if (!items.length) break;
    if (!newest) newest = items[0].dateUpdated ?? null;
    const fresh = items.filter((c) => !c.dateUpdated || +new Date(c.dateUpdated) >= floor);
    await upsertChunks('ghl_contacts', contactRows(fresh), 'contact_id');
    rows += fresh.length;
    if (fresh.length < items.length) break; // reached what is already stored
    after = items[items.length - 1].searchAfter ?? null;
    if (!after) break;
  }
  await setState('ghl_contacts_recent', { cursor: JSON.stringify({ watermark: newest ?? watermark }), last_synced_at: new Date().toISOString(), last_error: null });
  return { done: true, rows };
}

const oppUrl = () => `/opportunities/search?location_id=${ghlLocation()}&pipeline_id=${PIPELINE()}&limit=100`;

async function oppSaver() {
  const pipes = (await ghl<{ pipelines: GRow[] }>(`/opportunities/pipelines?locationId=${ghlLocation()}`)).pipelines ?? [];
  const stageName = new Map<string, string>();
  for (const p of pipes) for (const s of p.stages ?? []) stageName.set(s.id, s.name);
  return async (items: GRow[]) => {
    await upsertChunks(
      'ghl_opportunities',
      items.map((o) => ({
        opp_id: o.id,
        contact_id: o.contactId ?? null,
        pipeline_id: o.pipelineId,
        stage_id: o.pipelineStageId,
        stage_name: stageName.get(o.pipelineStageId) ?? null,
        status: o.status ?? null,
        monetary_value: o.monetaryValue ?? 0,
        assigned_to: o.assignedTo ?? null,
        created_at: o.createdAt ?? null,
        stage_changed_at: o.lastStageChangeAt ?? null,
        status_changed_at: o.lastStatusChangeAt ?? null,
        synced_at: new Date().toISOString(),
      })),
      'opp_id',
    );
  };
}

/** Full walk with a stored cursor (newest created first). Not restarted before restartAfterMs. */
export async function syncGhlOpportunities(deadline: number, restartAfterMs = 45 * 60 * 1000) {
  const save = await oppSaver();
  const r = await scan('ghl_opportunities', oppUrl(), restartAfterMs, deadline, 'opportunities', save);
  return { oppsRows: r.rows, oppsDone: r.skipped ? true : r.done };
}

/** Quick pass over the newest pages (default 1,000 opportunities). Leaves the full-walk cursor alone. */
export async function syncGhlOpportunitiesRecent(deadline: number, pages = 10) {
  const save = await oppSaver();
  let url: string | null = oppUrl();
  let rows = 0;
  for (let i = 0; i < pages && url; i++) {
    if (Date.now() > deadline) return { done: false, rows };
    const r: GRow = await ghl<GRow>(url);
    const items = (r.opportunities ?? []) as GRow[];
    await save(items);
    rows += items.length;
    const next: string | undefined = r.meta?.nextPageUrl;
    url = next && items.length ? relPath(next) : null;
  }
  return { done: true, rows };
}

export async function syncGhl(budgetMs = 240000) {
  const deadline = Date.now() + budgetMs;
  const users = await syncGhlUsers();
  const linkedTests = await linkTestContacts();
  const appts = await syncGhlAppointments(deadline);
  const calls = await syncGhlCalls(deadline);
  const opps = await syncGhlOpportunities(deadline);
  const contacts = await syncGhlContacts(deadline);
  return { users, linkedTests, ...appts, ...calls, ...opps, ...contacts };
}
