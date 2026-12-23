import { NextResponse } from "next/server";
import { cronOk, publicError, requireUser } from "@/lib/auth";
import { refresh } from "@/lib/refresh";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function run(full = false) {
  try {
    return NextResponse.json(await refresh(45_000, full));
  } catch (e) {
    return NextResponse.json({ status: "error", error: publicError(e, "The data could not be refreshed.") }, { status: 500 });
  }
}

// Dashboard (button and page open). One run at a time, repeated calls within seconds are answered without a new sync.
export async function POST() {
  const denied = await requireUser();
  if (denied) return denied;
  return run();
}

// Daily safety net from the scheduler.
export async function GET(req: Request) {
  if (!cronOk(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return run(true);
}
