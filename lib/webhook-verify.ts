import { createHmac, createPublicKey, timingSafeEqual, verify } from "crypto";

// Local testing only: set WEBHOOK_SKIP_VERIFY=1 in .env.local. Ignored in production builds.
const skip = () => process.env.WEBHOOK_SKIP_VERIFY === "1" && process.env.NODE_ENV !== "production";

/** Close: HMAC-SHA256 over (close-sig-timestamp + raw body), key = hex signature_key from the subscription. */
export function verifyClose(raw: string, headers: Headers): boolean {
  if (skip()) return true;
  const key = process.env.CLOSE_WEBHOOK_SIGNATURE_KEY;
  const ts = headers.get("close-sig-timestamp");
  const sig = headers.get("close-sig-hash");
  if (!key || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 600) return false; // replay window, 10 minutes
  const mine = createHmac("sha256", Buffer.from(key, "hex")).update(ts + raw).digest("hex");
  return mine.length === sig.length && timingSafeEqual(Buffer.from(mine), Buffer.from(sig));
}

const keyCache = new Map<string, string>(); // kid -> PEM. Keys do not change per kid.

async function ghlKey(kid: string): Promise<string | null> {
  const hit = keyCache.get(kid);
  if (hit) return hit;
  if (!/^[A-Za-z0-9_-]{16}$/.test(kid)) return null;
  const res = await fetch(`https://services.leadconnectorhq.com/marketplace/webhook/verification-key/${kid}`, {
    headers: { Accept: "application/json", Version: "2021-07-28", ...(process.env.GHL_API_KEY ? { Authorization: `Bearer ${process.env.GHL_API_KEY}` } : {}) },
  });
  if (!res.ok) return null;
  const j = (await res.json()) as { algorithm?: string; publicKey?: string };
  if (j.algorithm !== "Ed25519" || !j.publicKey) return null;
  keyCache.set(kid, j.publicKey);
  return j.publicKey;
}

/** GHL marketplace webhooks: Ed25519 signature (base64) over the raw body. The key is looked up by key id,
 *  so the 2026-12-21 key rotation needs no change here. */
export async function verifyGhl(raw: string, headers: Headers): Promise<boolean> {
  if (skip()) return true;
  const sig = headers.get("x-ghl-signature");
  const kid = headers.get("x-ghl-signature-kid");
  if (!sig || sig === "N/A" || !kid) return false;
  const pem = await ghlKey(kid);
  if (!pem) return false;
  try {
    return verify(null, Buffer.from(raw), createPublicKey(pem), Buffer.from(sig, "base64"));
  } catch {
    return false;
  }
}
