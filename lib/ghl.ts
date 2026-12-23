const BASE = "https://services.leadconnectorhq.com";

export const ghlLocation = () => {
  const id = process.env.GHL_LOCATION_ID;
  if (!id) throw new Error("GHL_LOCATION_ID is missing");
  return id;
};

function headers(): Record<string, string> {
  const key = process.env.GHL_API_KEY;
  if (!key) throw new Error("GHL_API_KEY is missing");
  return { Authorization: `Bearer ${key}`, Version: "2021-07-28", Accept: "application/json", "Content-Type": "application/json" };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GRow = Record<string, any>;

// Counts GHL requests in this server process so the logs show what a refresh costs (GHL allows 200,000 a day).
let calls = 0;
let blockedUntil = 0;
export const ghlCalls = () => calls;

export async function ghl<T = GRow>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  if (Date.now() < blockedUntil) {
    throw new Error(`GHL daily request limit reached, resets in about ${Math.ceil((blockedUntil - Date.now()) / 60000)} min`);
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    calls++;
    const res = await fetch(BASE + path, {
      method: init?.method ?? "GET",
      headers: headers(),
      body: init?.body ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
    if (res.status === 429 && res.headers.get("x-ratelimit-daily-remaining") === "0") {
      // Retrying cannot help until the daily window resets: fail at once and stop the other calls too.
      const resetMs = Number(res.headers.get("x-ratelimit-daily-reset")) || 15 * 60_000;
      blockedUntil = Date.now() + resetMs;
      throw new Error(`GHL daily request limit reached, resets in about ${Math.ceil(resetMs / 60000)} min`);
    }
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error(`GHL ${path} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }
  throw new Error(`GHL ${path}: too many retries`);
}
