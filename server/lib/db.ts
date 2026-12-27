/**
 * Database access. Production: Neon Postgres over its HTTP SQL API (serverless driver).
 * Local dev / tests: PGlite (WASM Postgres with pgvector) so the repo runs with zero setup.
 *
 *   q(sql, params)        -> rows
 *   tx([[sql, params],..]) -> rows[] per statement, executed atomically
 */
import { env, xfetch } from "./config";

type Row = any;
interface Driver {
  kind: "neon" | "pglite";
  q(text: string, params?: any[]): Promise<Row[]>;
  tx(stmts: [string, any[]?][]): Promise<Row[][]>;
  hasVector: boolean;
}

let driver: Driver | null = null;
let initPromise: Promise<Driver> | null = null;

async function makeNeon(): Promise<Driver> {
  const { neon, neonConfig } = await import("@neondatabase/serverless");
  let conn = env("DATABASE_URL");
  const proxyBase = env("NEON_BASE_URL");
  const proxyToken = env("NEON_PROXY_TOKEN");
  const extraHeaders: Record<string, string> = {};
  if (proxyBase) {
    // Credential proxy injects the real Neon-Connection-String header; we send a placeholder.
    const host = env("NEON_HOST", "proxy.neon.tech");
    conn = conn || `postgresql://app:placeholder@${host}/${env("NEON_DB", "neondb")}?sslmode=require`;
    neonConfig.fetchEndpoint = () => `${proxyBase.replace(/\/$/, "")}/sql`;
    if (proxyToken) extraHeaders["x-api-key"] = proxyToken;
  }
  neonConfig.fetchFunction = (url: string, init: any) => {
    const h: Record<string, string> = {};
    new Headers(init?.headers || {}).forEach((v, k) => { h[k] = v; });
    // behind the proxy the real connection string is injected; never send the placeholder
    if (proxyBase) delete h["neon-connection-string"];
    return xfetch(url, { ...init, headers: { ...h, ...extraHeaders }, timeoutMs: 30000 });
  };
  const sql = neon(conn, { fullResults: false } as any) as any;
  return {
    kind: "neon",
    hasVector: true,
    q: (text, params = []) => sql.query(text, params),
    tx: (stmts) => sql.transaction(stmts.map(([t, p]) => sql.query(t, p || []))),
  };
}

async function makePglite(): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  const dir = env("PGLITE_DIR"); // empty -> in-memory
  const db = await PGlite.create(dir || undefined, { extensions: { vector } } as any);
  return {
    kind: "pglite",
    hasVector: true,
    q: async (text, params = []) => (await db.query(text, params)).rows as Row[],
    tx: async (stmts) =>
      db.transaction(async (t: any) => {
        const out: Row[][] = [];
        for (const [s, p] of stmts) out.push((await t.query(s, p || [])).rows);
        return out;
      }),
  };
}

export async function getDb(): Promise<Driver> {
  if (driver) return driver;
  if (!initPromise) {
    initPromise = (async () => {
      const useNeon = !!(env("DATABASE_URL") || env("NEON_BASE_URL"));
      driver = useNeon ? await makeNeon() : await makePglite();
      console.log(`[db] using ${driver.kind}`);
      return driver;
    })();
  }
  return initPromise;
}

export async function q<T = Row>(text: string, params: any[] = []): Promise<T[]> {
  return (await getDb()).q(text, params) as Promise<T[]>;
}
export async function q1<T = Row>(text: string, params: any[] = []): Promise<T | undefined> {
  return (await q<T>(text, params))[0];
}
export async function tx(stmts: [string, any[]?][]): Promise<Row[][]> {
  return (await getDb()).tx(stmts);
}

/** pgvector literal */
export const vec = (v: number[]) => `[${v.map((x) => x.toFixed(6)).join(",")}]`;
