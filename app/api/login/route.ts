import { NextResponse, after } from "next/server";
import { refresh } from "@/lib/refresh";
import { supabase } from "@/lib/supabase";
import { DUMMY_HASH, verifyPassword } from "@/lib/password";
import { COOKIE, cookieOptions, makeToken } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // the data refresh below runs after the answer was sent

const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const fail = (status = 401) => NextResponse.json({ error: "Wrong e-mail or password." }, { status });

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password || password.length > 200) return fail();

  const db = supabase();
  const { data: u } = await db.from("dashboard_users").select("id,password_hash,failed_count,locked_until").eq("email", email).maybeSingle();

  // Same work whether the account exists or not, and the same answer for every failure.
  const ok = await verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
  if (u?.locked_until && +new Date(u.locked_until) > Date.now()) return fail(429);
  if (!u || !ok) {
    if (u) {
      const n = (u.failed_count ?? 0) + 1;
      await db.from("dashboard_users").update(n >= MAX_FAILS ? { failed_count: 0, locked_until: new Date(Date.now() + LOCK_MS).toISOString() } : { failed_count: n }).eq("id", u.id);
    }
    return fail();
  }

  await db.from("dashboard_users").update({ failed_count: 0, locked_until: null }).eq("id", u.id);
  // Start updating the data right away, while the browser opens the dashboard. It joins this run (or finds it finished).
  after(async () => {
    try {
      await refresh();
    } catch (e) {
      console.error("[login] background refresh failed:", (e as Error).message);
    }
  });
  const res = NextResponse.json({ ok: true });
  const { token, maxAgeMs } = await makeToken(u.id);
  res.cookies.set(COOKIE, token, cookieOptions(maxAgeMs));
  return res;
}
