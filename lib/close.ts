const BASE = "https://api.close.com/api/v1";

function authHeader(): string {
  const key = process.env.CLOSE_API_KEY;
  if (!key) throw new Error("CLOSE_API_KEY is missing");
  return "Basic " + Buffer.from(key + ":").toString("base64");
}

type Params = Record<string, string | number | undefined>;

export async function closeGet<T>(path: string, params: Params = {}): Promise<T> {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers: { Authorization: authHeader() }, cache: "no-store" });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? "1");
      await new Promise((r) => setTimeout(r, Math.max(1, wait) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Close ${path} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }
  throw new Error(`Close ${path}: rate limited`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export async function closeAll(path: string, params: Params = {}): Promise<Row[]> {
  const out: Row[] = [];
  for (let skip = 0; ; ) {
    const r = await closeGet<{ data: Row[]; has_more: boolean }>(path, { ...params, _limit: 100, _skip: skip });
    out.push(...r.data);
    if (!r.has_more || r.data.length === 0) break;
    skip += r.data.length;
  }
  return out;
}
