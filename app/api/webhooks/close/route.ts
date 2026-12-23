import { after, NextResponse } from "next/server";
import { verifyClose } from "@/lib/webhook-verify";
import { applyClose, finishEvent, recordEvent } from "@/lib/webhooks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const raw = await req.text(); // raw body, the signature is computed over it
  if (!verifyClose(raw, req.headers)) return NextResponse.json({ error: "bad signature" }, { status: 401 });

  let body: { event?: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }
  const ev = body.event;
  if (!ev?.id) return NextResponse.json({ error: "no event" }, { status: 400 });

  try {
    if (!(await recordEvent("close", ev.id, `${ev.object_type}.${ev.action}`, body))) {
      return NextResponse.json({ ok: true, duplicate: true });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 }); // Close retries
  }

  // Answer within the 15 s limit, apply the change after the response.
  after(async () => {
    try {
      await applyClose(ev);
      await finishEvent("close", ev.id);
    } catch (e) {
      await finishEvent("close", ev.id, (e as Error).message); // the 30 min pull sync repairs it
    }
  });
  return NextResponse.json({ ok: true });
}
