import { NextResponse } from "next/server";
import { publicError, requireUser } from "@/lib/auth";
import { etDay, loadMetrics } from "@/lib/metrics";

export const dynamic = "force-dynamic";

const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function GET(req: Request) {
  const denied = await requireUser();
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const today = etDay(new Date().toISOString());
  const from = isDay(q.get("from")) ? q.get("from")! : today.slice(0, 8) + "01";
  const to = isDay(q.get("to")) ? q.get("to")! : today;
  try {
    const t = Date.now();
    const out = await loadMetrics(from, to);
    const tm = out.meta.timing;
    const per = Object.entries(tm.tables).map(([k, v]) => `${k} ${v.rows} rows ${(v as { cached?: boolean }).cached ? "cached" : v.ms + "ms"}`).join(", ");
    console.log(`[metrics] ${from}..${to} total ${Date.now() - t}ms (database ${tm.loadMs}ms, calculation ${tm.computeMs}ms) | ${per}`);
    return NextResponse.json(out, { headers: { "Server-Timing": `db;dur=${tm.loadMs}, calc;dur=${tm.computeMs}` } });
  } catch (e) {
    return NextResponse.json({ error: publicError(e, "The data could not be loaded.") }, { status: 500 });
  }
}
