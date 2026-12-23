import { createHash } from "crypto";
import { after, NextResponse } from "next/server";
import { verifyGhl } from "@/lib/webhook-verify";
import { applyGhl, finishEvent, recordEvent } from "@/lib/webhooks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifyGhl(raw, req.headers))) return NextResponse.json({ error: "bad signature" }, { status: 401 });

  let body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  // Every retry of one delivery has the same webhookId. Fall back to a hash of the body.
  const id: string = body.webhookId ?? createHash("sha256").update(raw).digest("hex");
  try {
    if (!(await recordEvent("ghl", id, String(body.type ?? "unknown"), body))) {
      return NextResponse.json({ ok: true, duplicate: true });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  after(async () => {
    try {
      const r = await applyGhl(body);
      if (r.after) await r.after();
      await finishEvent("ghl", id);
    } catch (e) {
      await finishEvent("ghl", id, (e as Error).message);
    }
  });
  return NextResponse.json({ ok: true });
}
