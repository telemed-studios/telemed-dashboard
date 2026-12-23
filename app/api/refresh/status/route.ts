import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getState } from "@/lib/sync-ghl";

export const dynamic = "force-dynamic";

const STEPS = ["close", "ghl_users", "ghl_appointments", "ghl_contacts", "ghl_opportunities"];

// Cheap read of the running cycle, so the page can show which step is running. Protected by the login middleware.
export async function GET() {
  const denied = await requireUser();
  if (denied) return denied;
  try {
    const cyc = await getState("refresh_cycle");
    const c = cyc.cursor ? (JSON.parse(cyc.cursor) as { done: string[]; errors?: Record<string, string>; ms?: Record<string, number> }) : null;
    return NextResponse.json({ steps: STEPS, done: c?.done ?? [], ms: c?.ms ?? {}, errors: c?.errors ?? {}, active: !!c });
  } catch (e) {
    console.error("[status]", e);
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
}
