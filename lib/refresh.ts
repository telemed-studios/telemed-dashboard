import { randomUUID } from "crypto";
import { supabase } from "./supabase";
import { ghlCalls } from "./ghl";
import { syncClose } from "./sync-close";
import { getState, linkTestContacts, readScan, setState, syncGhlAppointments, syncGhlContactsRecent, syncGhlOpportunities, syncGhlOpportunitiesRecent, syncGhlUsers } from "./sync-ghl";

/* One refresh = the steps below, resumed across calls until all are done (a call has ~45 s on the free plan).
 * - Only one refresh runs at a time (lock row in sync_state, expires after LOCK_MS in case a run dies).
 * - A refresh that finished less than COOLDOWN_MS ago is not repeated, so many clicks cost one run.
 */

const LOCK_MS = 90_000;
const COOLDOWN_MS = 20_000;
const OPPS_RESCAN_MS = 30 * 60_000;

type Step = { name: string; run: (deadline: number, full: boolean) => Promise<boolean> };
const STEPS: Step[] = [
  { name: "close", run: async (_d, full) => (await syncClose({ full }), true) },
  { name: "ghl_users", run: async () => (await syncGhlUsers(), await linkTestContacts(), true) },
  { name: "ghl_appointments", run: async (d) => (await syncGhlAppointments(d, 14), true) },
  { name: "ghl_contacts", run: async (d) => (await syncGhlContactsRecent(d)).done },
  {
    name: "ghl_opportunities",
    run: async (d) => {
      // Full walk every OPPS_RESCAN_MS (or finishing one in progress); otherwise only the newest pages.
      const st = await readScan("ghl_opportunities");
      const due = !st.completedAt || Date.now() - +new Date(st.completedAt) >= OPPS_RESCAN_MS;
      if (st.url || due) return !!(await syncGhlOpportunities(d, OPPS_RESCAN_MS)).oppsDone;
      return (await syncGhlOpportunitiesRecent(d)).done;
    },
  },
];

type Cycle = { done: string[]; errors: Record<string, string>; ms?: Record<string, number> };

export type Progress = { steps: string[]; done: string[]; current?: string; ms: Record<string, number> };
const progressOf = (c: Cycle, current?: string): Progress => ({ steps: STEPS.map((x) => x.name), done: c.done, current, ms: c.ms ?? {} });

export type RefreshResult = {
  status: "done" | "partial" | "busy" | "fresh";
  lastRefresh: string | null;
  errors?: Record<string, string>;
  step?: string;
  progress?: Progress;
  totalMs?: number;
};

async function acquire(token: string): Promise<boolean> {
  const db = supabase();
  await db.from("sync_state").upsert({ source: "refresh_lock", updated_at: new Date().toISOString() }, { onConflict: "source", ignoreDuplicates: true });
  const cutoff = new Date(Date.now() - LOCK_MS).toISOString();
  const { data } = await db
    .from("sync_state")
    .update({ cursor: token, last_synced_at: new Date().toISOString() })
    .eq("source", "refresh_lock")
    .or(`cursor.is.null,last_synced_at.lt.${cutoff}`)
    .select("source");
  return !!data?.length;
}
const release = (token: string) => supabase().from("sync_state").update({ cursor: null }).eq("source", "refresh_lock").eq("cursor", token);

// Several calls in the same server instance share one run.
let running: Promise<RefreshResult> | null = null;

/** full = the daily run: re-reads all Close leads and activities, so late edits are picked up too. */
export function refresh(budgetMs = 45_000, full = false): Promise<RefreshResult> {
  if (!running) running = doRefresh(budgetMs, full).finally(() => (running = null));
  return running;
}

async function doRefresh(budgetMs: number, full: boolean): Promise<RefreshResult> {
  const last = await getState("refresh");
  const cyc = await getState("refresh_cycle");
  const inCycle = !!cyc.cursor;
  if (!inCycle && last.last_synced_at && Date.now() - +new Date(last.last_synced_at) < COOLDOWN_MS) {
    return { status: "fresh", lastRefresh: last.last_synced_at };
  }

  const token = randomUUID();
  if (!(await acquire(token))) return { status: "busy", lastRefresh: last.last_synced_at };

  try {
    const deadline = Date.now() + budgetMs;
    const cycle: Cycle = cyc.cursor ? JSON.parse(cyc.cursor) : { done: [], errors: {}, ms: {} };
    cycle.ms ??= {};
    const callStart = Date.now();
    let current: string | undefined;
    // The cycle row is written one write after another, each one with the state at that moment.
    let writes: Promise<unknown> = Promise.resolve();
    const save = () => (writes = writes.then(() => setState("refresh_cycle", { cursor: JSON.stringify(cycle), last_synced_at: new Date().toISOString() })));
    const runStep = async (step: Step) => {
      current = step.name;
      const t0 = Date.now();
      const g0 = ghlCalls();
      try {
        if (await step.run(deadline, full)) cycle.done.push(step.name);
      } catch (e) {
        cycle.errors[step.name] = (e as Error).message; // skip it this round, report it
        cycle.done.push(step.name);
      }
      const took = Date.now() - t0;
      cycle.ms![step.name] = (cycle.ms![step.name] ?? 0) + took;
      console.log(`[refresh] ${step.name} ${took} ms${step.name === "close" ? "" : `, about ${ghlCalls() - g0} GHL requests`} ${cycle.done.includes(step.name) ? "(done)" : "(continues in the next call)"}${cycle.errors[step.name] ? " ERROR: " + cycle.errors[step.name] : ""}`);
      await save();
    };
    const chain = async (steps: Step[]) => {
      for (const step of steps) {
        if (cycle.done.includes(step.name)) continue;
        if (Date.now() > deadline) break;
        await runStep(step);
      }
    };
    // Close and GoHighLevel do not depend on each other, so they run at the same time.
    await Promise.all([chain(STEPS.filter((x) => x.name === "close")), chain(STEPS.filter((x) => x.name !== "close"))]);
    await writes;

    if (STEPS.every((s) => cycle.done.includes(s.name))) {
      const failed = Object.keys(cycle.errors).length > 0;
      const now = new Date().toISOString();
      await setState("refresh_cycle", { cursor: null, last_synced_at: now });
      if (!failed) await setState("refresh", { last_synced_at: now, last_error: null });
      else await setState("refresh", { last_error: JSON.stringify(cycle.errors) });
      const sum = Object.values(cycle.ms).reduce((a, b) => a + b, 0);
      console.log(`[refresh] cycle finished: total ${sum} ms of work | ${Object.entries(cycle.ms).map(([k, v]) => `${k} ${v}ms`).join(", ")}${failed ? " | ERRORS " + JSON.stringify(cycle.errors) : ""}`);
      return { status: "done", lastRefresh: failed ? last.last_synced_at : now, errors: failed ? cycle.errors : undefined, progress: progressOf(cycle), totalMs: Date.now() - callStart };
    }
    return { status: "partial", lastRefresh: last.last_synced_at, step: current, errors: Object.keys(cycle.errors).length ? cycle.errors : undefined, progress: progressOf(cycle, current), totalMs: Date.now() - callStart };
  } finally {
    await release(token);
  }
}
