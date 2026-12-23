import { fetchAll as fetchAllBase } from "./supabase";

/* Sources
 * GHL (main): appointments, dialer calls, opportunities (applications, offers, contracts, deals, value),
 *             contact "Appointment Outcome" (fills calls that have no status).
 * Close: cash collected (11), objections (12), reschedule signals (03/04/06/07), partial applications (01).
 */

export type Act = {
  close_activity_id: string;
  close_lead_id: string;
  type_code: string;
  activity_type: string | null;
  outcome: string | null;
  reason: string | null;
  rescheduled: boolean | null;
  offer_made: boolean | null;
  date_booked: string | null;
  date_of_call: string | null;
  event_date: string | null;
  initial_payment: number | null;
  package_total_fee: number | null;
  objections: string | null;
  setter_user_id: string | null;
  closer_user_id: string | null;
  created_at: string;
};
type Appt = {
  contact_id: string | null;
  kind: string;
  status: string | null;
  assigned_user_id: string | null;
  start_time: string;
  date_added: string | null;
  deleted: boolean;
};
type Opp = {
  opp_id: string;
  contact_id: string | null;
  stage_name: string | null;
  status: string | null;
  monetary_value: number | null;
  assigned_to: string | null;
  created_at: string | null;
  stage_changed_at: string | null;
  status_changed_at: string | null;
};
type Deals = { opps: Opp[]; followupContacts: Set<string>; held: Set<string>; closerOf: Map<string, string> };
const noDeals: Deals = { opps: [], followupContacts: new Set(), held: new Set(), closerOf: new Map() };
// Calls are Close calls (the dialer logs them in Close).
type GCall = { close_lead_id: string; close_user_id: string | null; direction: string | null; duration_seconds: number | null; created_at: string };
type AppRef = { close_lead_id: string; created_at: string };

// First application per lead from Close form 01, used for speed to lead and not called yet.
function closeApps(acts: Act[], r: Range): AppRef[] {
  const seen = new Map<string, AppRef>();
  for (const a of acts) {
    if (a.type_code !== "01" || !a.activity_type?.startsWith("Application Submitted") || !inR(etDay(a.created_at), r)) continue;
    const cur = seen.get(a.close_lead_id);
    if (!cur || a.created_at < cur.created_at) seen.set(a.close_lead_id, { close_lead_id: a.close_lead_id, created_at: a.created_at });
  }
  return [...seen.values()];
}
type Lead = { close_lead_id: string; phone: string | null; ghl_contact_id: string | null; is_test: boolean };

/* ---------- GHL pipeline stages ---------- */
const stage = (o: Opp) => (o.stage_name ?? "").toLowerCase();
// Stage is the current state, so a lead that moved on to "Bad Fit / Didn't Close" after an offer is not counted (unknown if the offer was made).
const isOffer = (o: Opp, held: Set<string>) =>
  o.status === "won" ||
  /follow up\/\s*no deposit|deposit\s*\/\s*fu booked|close to the|closed/.test(stage(o));
// One lead counts once, even with several opportunities.
const onePerLead = (xs: Opp[]) => {
  const m = new Map<string, Opp>();
  for (const o of xs) { const k = o.contact_id ?? o.opp_id; if (!m.has(k)) m.set(k, o); }
  return [...m.values()];
};
const isContract = (o: Opp) => o.status === "won" || /deposit\s*\/\s*fu booked|closed/.test(stage(o));
const isLost = (o: Opp) => o.status === "lost" || o.status === "abandoned" || /bad fit/.test(stage(o));

// Contact "Appointment Outcome" fills the latest due call that has no status in GHL.
const OUTCOME: Record<string, string> = {
  "No Showed": "noshow",
  Cancelled: "cancelled",
  Closed: "showed",
  "Showed - Didn't Close": "showed",
  "Showed - FUP Booked": "showed",
  Rescheduled: "rescheduled",
};

const ET = "America/New_York";
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit" });
// Formatting a date through Intl is slow and the same timestamps are read many times, so remember the result.
const dayCache = new Map<string, string>();
export const etDay = (iso: string) => {
  let d = dayCache.get(iso);
  if (d === undefined) {
    d = fmt.format(new Date(iso));
    if (dayCache.size > 200_000) dayCache.clear();
    dayCache.set(iso, d);
  }
  return d;
};

type Range = { from: string; to: string; today: string };
const inR = (d: string | null | undefined, r: Range) => !!d && d >= r.from && d <= r.to;
const ratio = (n: number, d: number) => (d ? n / d : null);
const uniq = (xs: string[]) => new Set(xs).size;
const last10 = (s: string | null) => (s ? s.replace(/\D/g, "").slice(-10) : "");
const dayDiff = (a: string, b: string) => Math.round((+new Date(a + "T00:00:00Z") - +new Date(b + "T00:00:00Z")) / 86400000);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/* ---------- GHL appointments ---------- */

function apptStage(all: Appt[], kind: string, r: Range) {
  const live = all.filter((a) => a.kind === kind && !a.deleted && a.status !== "invalid");
  const booked = live.filter((a) => a.date_added && inR(etDay(a.date_added), r)).length;
  // Due: the call date has passed. A moved appointment keeps its id, so it is due on its new date only.
  const due = live.filter((a) => {
    const d = etDay(a.start_time);
    return inR(d, r) && d < r.today;
  });
  const n = (s: string) => due.filter((a) => a.status === s).length;
  const shows = n("showed");
  return {
    booked,
    due: due.length,
    shows,
    showRate: ratio(shows, due.length),
    noShowRate: ratio(n("noshow"), due.length),
    cancelRate: ratio(n("cancelled"), due.length),
    missingOutcome: due.filter((a) => a.status === "confirmed" || a.status === "new").length,
    dueRows: due,
  };
}

// Reschedules are not visible in GHL (the id stays the same), but Close logs them (03/06 Rescheduled = Yes, 04/07).
function reschedules(acts: Act[], book: string, notDone: string, reason: string, r: Range) {
  return new Set<string>([
    ...acts.filter((a) => a.type_code === notDone && a.reason === reason && inR(a.date_of_call, r)).map((a) => a.close_lead_id),
    ...acts.filter((a) => a.type_code === book && a.rescheduled && inR(etDay(a.created_at), r)).map((a) => a.close_lead_id),
  ]).size;
}

function core(acts: Act[], appts: Appt[], r: Range, g: Deals = noDeals) {
  const disc = apptStage(appts, "discovery", r);
  const cons = apptStage(appts, "consultation", r);

  // Discovery that turned into a consultation: same contact has a consultation booked after the discovery call.
  const consAdded = new Map<string, number[]>();
  for (const a of appts) {
    if (a.kind !== "consultation" || a.deleted || !a.contact_id || !a.date_added) continue;
    (consAdded.get(a.contact_id) ?? consAdded.set(a.contact_id, []).get(a.contact_id)!).push(+new Date(a.date_added));
  }
  const showedDisc = disc.dueRows.filter((a) => a.status === "showed");
  const toConsultation = showedDisc.filter(
    (a) => a.contact_id && (consAdded.get(a.contact_id) ?? []).some((t) => t >= +new Date(a.start_time)),
  ).length;

  // Applications: one per person, on the day the opportunity was created.
  const appSeen = new Map<string, { contact_id: string | null; created_at: string }>();
  for (const o of g.opps) {
    if (!o.created_at || !inR(etDay(o.created_at), r)) continue;
    const key = o.contact_id ?? o.opp_id;
    const cur = appSeen.get(key);
    if (!cur || o.created_at < cur.created_at) appSeen.set(key, { contact_id: o.contact_id, created_at: o.created_at });
  }
  const applications = [...appSeen.values()];

  const stageDay = (o: Opp) => (o.stage_changed_at ?? o.created_at) ? etDay((o.stage_changed_at ?? o.created_at) as string) : null;
  const statusDay = (o: Opp) => { const t = o.status_changed_at ?? o.stage_changed_at ?? o.created_at; return t ? etDay(t) : null; };
  const offerOpps = onePerLead(g.opps.filter((o) => isOffer(o, g.held) && inR(stageDay(o), r)));
  const offers = offerOpps.length;
  const offersFollowUp = offerOpps.filter((o) => o.contact_id && g.followupContacts.has(o.contact_id)).length;
  const contractsSent = onePerLead(g.opps.filter((o) => isContract(o) && inR(stageDay(o), r))).length;
  const won = onePerLead(g.opps.filter((o) => o.status === "won" && inR(statusDay(o), r)));
  const lost = onePerLead(g.opps.filter((o) => isLost(o) && inR(stageDay(o), r)));
  const value = won.reduce((n, o) => n + (o.monetary_value ?? 0), 0);
  // Cash and objections exist only in Close (forms 11 and 12).
  const closeWon = acts.filter((a) => a.type_code === "11" && inR(a.event_date ?? etDay(a.created_at), r));
  const lostClose = acts.filter((a) => a.type_code === "12" && inR(a.event_date ?? etDay(a.created_at), r));
  const cash = closeWon.reduce((n, a) => n + (a.initial_payment ?? 0), 0);

  return {
    applications,
    disc,
    cons,
    toConsultation,
    toConsultationRate: ratio(toConsultation, disc.shows),
    offers,
    offersConsult: offers - offersFollowUp,
    offersFollowUp,
    contractsSent,
    won,
    lost,
    lostClose,
    cash,
    value,
    discResched: reschedules(acts, "03", "04", "Rescheduled", r),
    consResched: reschedules(acts, "06", "07", "Reschedule", r),
  };
}

/* ---------- Outreach (calls from the GHL dialer) ---------- */

function outreach(acts: Act[], calls: GCall[], apps: AppRef[], r: Range, callsThrough: string | null, callsFrom: string | null, perRep = false) {
  const out = calls.filter((c) => c.direction === "outbound" && inR(etDay(c.created_at), r));
  const over2 = out.filter((c) => (c.duration_seconds ?? 0) > 120).length;

  // Speed to lead: time from the 01 form to the first outbound call, in minutes.
  const byLead = new Map<string, number[]>();
  for (const c of calls) {
    if (c.direction !== "outbound") continue;
    (byLead.get(c.close_lead_id) ?? byLead.set(c.close_lead_id, []).get(c.close_lead_id)!).push(+new Date(c.created_at));
  }
  const gaps: number[] = [];
  let notCalledYet = 0;
  for (const a of apps) {
    if (!callsThrough || !callsFrom) continue;
    const day = etDay(a.created_at);
    if (day > callsThrough || day < callsFrom) continue; // calls are only logged in Close from callsFrom, earlier applications cannot be judged
    const t0 = +new Date(a.created_at);
    const first = (byLead.get(a.close_lead_id) ?? []).filter((t) => t >= t0).sort((x, y) => x - y)[0];
    if (first !== undefined) gaps.push((first - t0) / 60000);
    else if (!perRep) notCalledYet++; // per rep only the leads this rep actually called count
  }
  const connected = acts.filter((a) => a.type_code === "02" && inR(etDay(a.created_at), r)).length;
  return { dials: out.length, connectionRate2min: ratio(over2, out.length), connected, speedToLeadMinutes: median(gaps), notCalledYet: callsThrough && callsFrom && apps.some((a) => etDay(a.created_at) >= callsFrom) ? notCalledYet : null };
}

/* ---------- Time series ---------- */

function buckets(from: string, to: string): { label: string; from: string; to: string }[] {
  const days = dayDiff(to, from) + 1;
  const out: { label: string; from: string; to: string }[] = [];
  const d = new Date(from + "T00:00:00Z");
  const end = new Date(to + "T00:00:00Z");
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  if (days <= 45) {
    for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push({ label: iso(d).slice(5), from: iso(d), to: iso(d) });
  } else if (days <= 400) {
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday
    for (; d <= end; d.setUTCDate(d.getUTCDate() + 7)) {
      const e = new Date(d);
      e.setUTCDate(e.getUTCDate() + 6);
      out.push({ label: iso(d).slice(5), from: iso(d) < from ? from : iso(d), to: iso(e) > to ? to : iso(e) });
    }
  } else {
    d.setUTCDate(1);
    for (; d <= end; d.setUTCMonth(d.getUTCMonth() + 1)) {
      const e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      out.push({ label: iso(d).slice(0, 7), from: iso(d) < from ? from : iso(d), to: iso(e) > to ? to : iso(e) });
    }
  }
  return out;
}

/* ---------- Entry point ---------- */

// Changing the date filter only changes the calculation, not the stored data. So the tables are kept in memory
// for a short time and read again when a refresh has finished (the stamp changes) or after CACHE_MS.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; rows: unknown[] }>();
let cacheStamp = "";

export async function loadMetrics(from: string, to: string) {
  const tStart = Date.now();
  const tables: Record<string, { ms: number; rows: number; cached?: boolean }> = {};
  const fetchAll = async <X,>(table: string, cols: string, useCache = true): Promise<X[]> => {
    const t = Date.now();
    const key = table + "|" + cols;
    const hit = useCache ? cache.get(key) : undefined;
    if (hit && Date.now() - hit.at < CACHE_MS) {
      tables[table] = { ms: 0, rows: hit.rows.length, cached: true };
      return hit.rows as X[];
    }
    const rows = await fetchAllBase<X>(table, cols);
    if (useCache) cache.set(key, { at: Date.now(), rows });
    tables[table] = { ms: Date.now() - t, rows: rows.length };
    return rows;
  };
  // Small table, read every time: its refresh time tells whether the cached tables are still current.
  const sync = await fetchAll<{ source: string; last_synced_at: string | null }>("sync_state", "source,last_synced_at", false);
  const stamp = sync.find((x) => x.source === "refresh")?.last_synced_at ?? "";
  if (stamp !== cacheStamp) {
    cache.clear();
    cacheStamp = stamp;
  }
  const [leads, closeUsers, ghlUsers, allActs, allAppts, allCalls, allOpps, contacts] = await Promise.all([
    fetchAll<Lead>("leads", "close_lead_id,phone,ghl_contact_id,is_test"),
    fetchAll<{ close_user_id: string; name: string | null; email: string | null }>("crm_users", "close_user_id,name,email"),
    fetchAll<{ ghl_user_id: string; name: string | null; email: string | null }>("ghl_users", "ghl_user_id,name,email"),
    fetchAll<Act>(
      "activities",
      "close_activity_id,close_lead_id,type_code,activity_type,outcome,reason,rescheduled,offer_made,date_booked,date_of_call,event_date,initial_payment,package_total_fee,objections,setter_user_id,closer_user_id,created_at",
    ),
    fetchAll<Appt>("ghl_appointments", "contact_id,kind,status,assigned_user_id,start_time,date_added,deleted"),
    fetchAll<GCall>("calls", "close_lead_id,close_user_id,direction,duration_seconds,created_at"),
    fetchAll<Opp>("ghl_opportunities", "opp_id,contact_id,stage_name,status,monetary_value,assigned_to,created_at,stage_changed_at,status_changed_at"),
    fetchAll<{ contact_id: string; appointment_outcome: string | null }>("ghl_contacts", "contact_id,appointment_outcome"),
  ]);

  const loadMs = Date.now() - tStart;
  const testLeads = new Set(leads.filter((l) => l.is_test).map((l) => l.close_lead_id));
  const testContacts = new Set(leads.filter((l) => l.is_test && l.ghl_contact_id).map((l) => l.ghl_contact_id as string));
  const testPhones = new Set(leads.filter((l) => l.is_test).map((l) => last10(l.phone)).filter(Boolean));
  const acts = allActs.filter((a) => !testLeads.has(a.close_lead_id));
  const today = etDay(new Date().toISOString());
  const baseAppts = allAppts.filter((a) => !a.contact_id || !testContacts.has(a.contact_id));
  // Fill calls without a status from the contact's "Appointment Outcome" (latest due call of that contact).
  // Contacts that had a consultation or follow-up call booked (call date in the past).
  const heldAll = new Set(baseAppts.filter((a) => (a.kind === "consultation" || a.kind === "followup") && !a.deleted && a.contact_id && etDay(a.start_time) < today).map((a) => a.contact_id as string));
  const outcomeOf = new Map(contacts.filter((c) => c.appointment_outcome && OUTCOME[c.appointment_outcome]).map((c) => [c.contact_id, OUTCOME[c.appointment_outcome as string]] as const));
  // A contact whose opportunity reached an offer stage must have had a held call, even if no outcome was logged.
  for (const o of allOpps) if (o.contact_id && isOffer(o, heldAll) && !outcomeOf.has(o.contact_id)) outcomeOf.set(o.contact_id, "showed");
  const latestDue = new Map<string, Appt>();
  for (const a of baseAppts) {
    if (!a.contact_id || a.deleted || a.kind === "other" || !outcomeOf.has(a.contact_id) || etDay(a.start_time) >= today) continue;
    const cur = latestDue.get(a.contact_id);
    if (!cur || a.start_time > cur.start_time) latestDue.set(a.contact_id, a);
  }
  const appts = baseAppts.map((a) =>
    a.contact_id && latestDue.get(a.contact_id) === a && (a.status === "confirmed" || a.status === "new") ? { ...a, status: outcomeOf.get(a.contact_id) as string } : a,
  );
  const opps = allOpps.filter((o) => !o.contact_id || !testContacts.has(o.contact_id));
  const followupContacts = new Set(baseAppts.filter((a) => a.kind === "followup" && a.contact_id).map((a) => a.contact_id as string));
  // Closer of a contact = assignee of its latest consultation/follow-up call (offers belong to the closer who held the call).
  const closerOf = new Map<string, string>();
  const closerAt = new Map<string, string>();
  for (const a of baseAppts) {
    if ((a.kind !== "consultation" && a.kind !== "followup") || a.deleted || !a.contact_id || !a.assigned_user_id) continue;
    if (!closerAt.has(a.contact_id) || a.start_time > closerAt.get(a.contact_id)!) {
      closerAt.set(a.contact_id, a.start_time);
      closerOf.set(a.contact_id, a.assigned_user_id);
    }
  }
  const g: Deals = { opps, followupContacts, held: heldAll, closerOf };
  const calls = allCalls.filter((c) => !testLeads.has(c.close_lead_id));
  const callsThrough = calls.reduce<string | null>((m, c) => { const d = etDay(c.created_at); return !m || d > m ? d : m; }, null);
  const callsFrom = calls.reduce<string | null>((m, c) => { const d = etDay(c.created_at); return !m || d < m ? d : m; }, null);

  const r: Range = { from, to, today };
  const k = core(acts, appts, r, g);
  const apps = closeApps(acts, r);
  const o = outreach(acts, calls, apps, r, callsThrough, callsFrom);

  const objections: Record<string, number> = {};
  for (const a of k.lostClose) for (const x of (a.objections ?? "").split(", ").filter(Boolean)) objections[x] = (objections[x] ?? 0) + 1;

  const { dueRows: _d1, ...discovery } = k.disc;
  const { dueRows: _d2, ...consultation } = k.cons;
  void _d1;
  void _d2;

  // Reps. GHL user identity is the key; Close users join by e-mail.
  const ghlName = new Map(ghlUsers.map((u) => [u.ghl_user_id, u.name ?? u.email ?? u.ghl_user_id]));
  const ghlEmail = new Map(ghlUsers.map((u) => [u.ghl_user_id, (u.email ?? "").toLowerCase()]));
  const closeEmail = new Map(closeUsers.map((u) => [u.close_user_id, (u.email ?? "").toLowerCase()]));
  const apptsBy = (kind: string) => {
    const m = new Map<string, Appt[]>();
    for (const a of appts) {
      if (a.kind !== kind || !a.assigned_user_id) continue;
      (m.get(a.assigned_user_id) ?? m.set(a.assigned_user_id, []).get(a.assigned_user_id)!).push(a);
    }
    return m;
  };
  // A call has no agent, so it is credited to the setter who holds the contact's latest discovery appointment.
  const setterOfContact = new Map<string, string>();
  const latestStart = new Map<string, string>();
  for (const a of appts) {
    if (a.kind !== "discovery" || a.deleted || !a.contact_id || !a.assigned_user_id) continue;
    if (!latestStart.has(a.contact_id) || a.start_time > latestStart.get(a.contact_id)!) {
      latestStart.set(a.contact_id, a.start_time);
      setterOfContact.set(a.contact_id, a.assigned_user_id);
    }
  }
  const consAppts = appts.filter((a) => a.kind === "consultation");
  const setters = [...apptsBy("discovery")].map(([id, list]) => {
    const kk = core([], [...list, ...consAppts], r);
    const { dueRows, ...rest } = kk.disc;
    void dueRows;
    const email = ghlEmail.get(id);
    const mine = email ? acts.filter((a) => a.setter_user_id && closeEmail.get(a.setter_user_id) === email) : [];
    const resched = core(mine, [], r).discResched;
    const theirCalls = email ? calls.filter((c) => c.close_user_id && closeEmail.get(c.close_user_id) === email) : [];
    const o2 = outreach(mine, theirCalls, apps, r, callsThrough, callsFrom, true);
    return {
      id,
      name: ghlName.get(id) ?? id,
      ...rest,
      rescheduleRate: ratio(resched, rest.due),
      toConsultation: kk.toConsultation,
      toConsultationRate: kk.toConsultationRate,
      ...o2,
    };
  });
  const closers = [...apptsBy("consultation")].map(([id, list]) => {
    const s = core([], list, r).cons;
    const { dueRows, ...rest } = s;
    void dueRows;
    const email = ghlEmail.get(id);
    const mine = email ? acts.filter((a) => a.closer_user_id && closeEmail.get(a.closer_user_id) === email) : [];
    const kk = core(mine, [], r, { opps: opps.filter((o) => (o.contact_id && closerOf.get(o.contact_id)) === id || (!(o.contact_id && closerOf.has(o.contact_id)) && o.assigned_to === id)), followupContacts, held: heldAll, closerOf });
    return {
      id,
      name: ghlName.get(id) ?? id,
      ...rest,
      offers: kk.offers,
      offerRate: ratio(kk.offers, s.shows),
      contractsSent: kk.contractsSent,
      dealsWon: kk.won.length,
      closeRate: ratio(kk.won.length, s.shows),
      rescheduleRate: ratio(kk.consResched, s.due),
      consultationToContractRate: ratio(kk.contractsSent, s.shows),
      cash: kk.cash,
    };
  });
  const byBooked = (a: { booked: number; due: number }, b: { booked: number; due: number }) => b.booked + b.due - (a.booked + a.due);
  setters.sort(byBooked);
  closers.sort(byBooked);

  const series = buckets(from, to).map((b) => {
    const br: Range = { ...b, today: r.today };
    const x = core(acts, appts, br, g);
    return {
      label: b.label,
      applications: x.applications.length,
      discoveryBooked: x.disc.booked,
      discoveryShows: x.disc.shows,
      consultationBooked: x.cons.booked,
      consultationShows: x.cons.shows,
      offers: x.offers,
      contractsSent: x.contractsSent,
      dealsWon: x.won.length,
      cash: x.cash,
    };
  });

  return {
    range: r,
    overview: { newApplications: k.applications.length, partialApplications: uniq(acts.filter((a) => a.type_code === "01" && a.activity_type === "Partial Submit" && inR(etDay(a.created_at), r)).map((a) => a.close_lead_id)), ...o },
    discovery: { ...discovery, rescheduleRate: ratio(k.discResched, k.disc.due), toConsultation: k.toConsultation, toConsultationRate: k.toConsultationRate },
    consultation: {
      ...consultation,
      rescheduleRate: ratio(k.consResched, k.cons.due),
      outcomeCoverage: k.cons.due ? 1 - k.cons.missingOutcome / k.cons.due : null, // share of due calls that have an outcome
      offers: k.offers,
      offersConsult: k.offersConsult,
      offersFollowUp: k.offersFollowUp,
      offerRate: ratio(k.offers, k.cons.shows),
      contractsSent: k.contractsSent,
      consultationToContractRate: ratio(k.contractsSent, k.cons.shows),
      dealsWon: k.won.length,
      closeRate: ratio(k.won.length, k.cons.shows),
    },
    deals: { contractsSent: k.contractsSent, dealsWon: k.won.length, dealsLost: k.lost.length, objections, cashCollected: k.cash, contractValue: k.value },
    funnel: [
      { step: "Application", n: k.applications.length },
      { step: "Discovery booked", n: k.disc.booked },
      { step: "Discovery show", n: k.disc.shows },
      { step: "Consultation booked", n: k.cons.booked },
      { step: "Consultation show", n: k.cons.shows },
      { step: "Offer made", n: k.offers },
      { step: "Contract sent", n: k.contractsSent },
      { step: "Deal won", n: k.won.length },
    ],
    series,
    setters,
    closers,
    meta: {
      testLeadsExcluded: testLeads.size,
      callsThrough,
      callsFrom,
      lastSync: Object.fromEntries(sync.map((s) => [s.source, s.last_synced_at])),
      timing: { loadMs, computeMs: Date.now() - tStart - loadMs, totalMs: Date.now() - tStart, tables },
    },
  };
}
