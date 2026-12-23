import { NextResponse } from "next/server";
import { cronOk } from "@/lib/auth";
import { syncClose } from "@/lib/sync-close";
import { syncGhl } from "@/lib/sync-ghl";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Called by the scheduler (vercel.json). Each source reports its own result, one failing does not stop the other.
export async function GET(req: Request) {
  if (!cronOk(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const out: Record<string, unknown> = {};
  try {
    out.close = await syncClose();
  } catch (e) {
    out.close = { error: (e as Error).message };
  }
  try {
    out.ghl = await syncGhl(180000);
  } catch (e) {
    out.ghl = { error: (e as Error).message };
  }
  return NextResponse.json(out);
}
