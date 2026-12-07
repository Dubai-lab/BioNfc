/** Small client for the Supabase Management API (used only by local scripts). */
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in web/.env.local`);
  return v;
}

const API = "https://api.supabase.com/v1";

export async function managementFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API}/projects/${required("SUPABASE_PROJECT_REF")}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${required("SUPABASE_ACCESS_TOKEN")}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}: ${body}`);
  }
  return res;
}

export async function runSql<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const res = await managementFetch("/database/query", {
    method: "POST",
    body: JSON.stringify({ query }),
  });
  const data: unknown = await res.json();
  return Array.isArray(data) ? (data as T[]) : [];
}
