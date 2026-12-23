import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, cookieOptions, makeToken, needsRenewal, readToken } from "@/lib/session";

// Everything needs a login except the login itself, the webhooks (they check their own signature)
// and the scheduler/sync routes (they check CRON_SECRET in the route).
const OPEN = ["/login", "/api/login", "/api/logout", "/api/webhooks/"];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (OPEN.some((p) => pathname === p || (p.endsWith("/") && pathname.startsWith(p)))) return NextResponse.next();
  if (req.headers.get("authorization")?.startsWith("Bearer ") && (pathname.startsWith("/api/sync/") || (pathname === "/api/refresh" && req.method === "GET"))) {
    return NextResponse.next(); // the route compares the token with CRON_SECRET
  }
  const session = await readToken(req.cookies.get(COOKIE)?.value);
  if (session) {
    const res = NextResponse.next();
    if (needsRenewal(session)) {
      // Signed in and active: extend the session (the login time stays the same, so the 90 day limit still holds).
      const { token, maxAgeMs } = await makeToken(session.uid, session.iat);
      res.cookies.set(COOKIE, token, cookieOptions(maxAgeMs));
    }
    return res;
  }
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
