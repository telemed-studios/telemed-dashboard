// Signed session token kept in an HttpOnly cookie. Uses Web Crypto only, so it works in middleware (edge) and in route handlers.
// Token = userId.issuedAt.expiresAt.signature (HMAC-SHA256). The browser's JavaScript can never read it (HttpOnly).
//
// Lifetime: valid for 30 days and renewed on use (at most once a day), so somebody who works with the dashboard
// regularly stays signed in. Nobody stays signed in for more than 90 days after the login, then a new login is needed.

// In production the cookie gets the __Host- prefix: the browser then only accepts it over HTTPS, for this exact host, with path "/".
export const COOKIE = process.env.NODE_ENV === "production" ? "__Host-td_session" : "td_session";
const DAY = 24 * 3600 * 1000;
export const SESSION_MS = 30 * DAY;
export const MAX_SESSION_MS = 90 * DAY;

export const cookieOptions = (maxAgeMs: number) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: Math.max(0, Math.floor(maxAgeMs / 1000)),
});

const enc = new TextEncoder();
function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET is missing or shorter than 32 characters");
  return s;
}
async function sign(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const same = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

export type Session = { uid: string; iat: number; exp: number };

/** `iat` is the time of the original login; keep it when renewing so the 90 day limit counts from the login. */
export async function makeToken(userId: string, iat = Date.now()): Promise<{ token: string; maxAgeMs: number }> {
  const exp = Math.min(Date.now() + SESSION_MS, iat + MAX_SESSION_MS);
  const body = `${userId}.${iat}.${exp}`;
  return { token: `${body}.${await sign(body)}`, maxAgeMs: exp - Date.now() };
}

/** Returns the session when the token is genuine and not expired. */
export async function readToken(token: string | undefined | null): Promise<Session | null> {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const body = token.slice(0, i);
  if (!same(token.slice(i + 1), await sign(body))) return null;
  const [uid, iat, exp] = body.split(".");
  if (!uid || !Number(iat) || !(Number(exp) > Date.now())) return null;
  return { uid, iat: Number(iat), exp: Number(exp) };
}

/** True when the token is more than a day old and can still be extended. */
export const needsRenewal = (s: Session) => s.exp - Date.now() < SESSION_MS - DAY && s.iat + MAX_SESSION_MS - Date.now() > DAY;
