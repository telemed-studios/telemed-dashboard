import { createClient, SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

// Server only. Uses the service role key, so never import this from a client component.
export function supabase(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing");
  client = createClient(url, key, { auth: { persistSession: false } });
  return client;
}

export async function fetchAll<T>(table: string, columns: string): Promise<T[]> {
  const page = 1000;
  // First page also returns the total, then all remaining pages are requested at the same time.
  const first = await supabase().from(table).select(columns, { count: "exact" }).range(0, page - 1);
  if (first.error) throw new Error(`${table}: ${first.error.message}`);
  const out: T[] = [...((first.data ?? []) as T[])];
  const total = first.count ?? out.length;
  if (out.length < page || total <= page) return out;
  const starts: number[] = [];
  for (let from = page; from < total; from += page) starts.push(from);
  const rest = await Promise.all(
    starts.map(async (from) => {
      const { data, error } = await supabase().from(table).select(columns).range(from, from + page - 1);
      if (error) throw new Error(`${table}: ${error.message}`);
      return (data ?? []) as T[];
    }),
  );
  for (const r of rest) out.push(...r);
  return out;
}

export async function upsertChunks(table: string, rows: object[], onConflict: string, size = 500) {
  for (let i = 0; i < rows.length; i += size) {
    const { error } = await supabase().from(table).upsert(rows.slice(i, i + size), { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}
