import { randomBytes, scrypt, timingSafeEqual } from "crypto";

// Format: scrypt$N$r$p$salt(base64)$hash(base64). The same format is written by scripts/create-user.mjs.
const run = (pw: string, salt: Buffer, N: number, r: number, p: number) =>
  new Promise<Buffer>((res, rej) => scrypt(pw, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await run(pw, salt, 16384, 8, 1);
  return `scrypt$16384$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await run(pw, Buffer.from(salt, "base64"), +N, +r, +p);
  return got.length === want.length && timingSafeEqual(got, want);
}

// Used to spend the same time when the e-mail is unknown.
export const DUMMY_HASH = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");
