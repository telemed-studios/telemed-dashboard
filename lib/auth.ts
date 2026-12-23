import { timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { COOKIE, readToken } from "./session";
import { supabase } from "./supabase";

// The middleware only checks the signature (it cannot ask the database cheaply). The data routes also check that the
// account still exists, so removing a login with the script ends that person's access within a minute.
const seen = new Map<string, number>();
const RECHECK_MS = 60_000;

/** Returns a 401 response when the caller is not a signed-in, existing user, otherwise null. */
export async function requireUser(): Promise<NextResponse | null> {
  const deny = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const s = await readToken((await cookies()).get(COOKIE)?.value);
  if (!s) return deny();
  const at = seen.get(s.uid);
  if (at && Date.now() - at < RECHECK_MS) return null;
  const { data } = await supabase().from("dashboard_users").select("id").eq("id", s.uid).maybeSingle();
  if (!data) {
    seen.delete(s.uid);
    return deny();
  }
  seen.set(s.uid, Date.now());
  return null;
}

/** Scheduler routes: "Authorization: Bearer <CRON_SECRET>", compared in constant time. Always refused when no secret is set. */
export function cronOk(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** What goes back to the browser when something fails: details only outside production, they stay in the server log. */
export const publicError = (e: unknown, fallback: string) => {
  console.error("[error]", e);
  return process.env.NODE_ENV === "production" ? fallback : (e as Error).message;
};
