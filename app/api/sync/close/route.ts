import { NextResponse } from "next/server";
import { cronOk } from "@/lib/auth";
import { syncClose } from "@/lib/sync-close";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!cronOk(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const full = new URL(req.url).searchParams.get("full") === "1";
  try {
    return NextResponse.json({ ok: true, ...(await syncClose({ full })) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
