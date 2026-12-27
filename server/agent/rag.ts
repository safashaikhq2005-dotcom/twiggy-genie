/**
 * RAG over the catalogue: every dish is embedded (Gemini gemini-embedding-001 @768d,
 * or Cloudflare bge-base-en-v1.5 @768d as fallback) and stored in Neon pgvector.
 * search_restaurants does hybrid retrieval: hard SQL/code filters for safety, then
 * cosine similarity + keyword overlap for relevance.
 */
import { CONFIG, upstream, xfetch, env } from "../lib/config";
import { q, vec } from "../lib/db";

type EmbedProvider = "gemini" | "cloudflare";

function providers(): EmbedProvider[] {
  const pref = env("EMBED_PROVIDER", "gemini") as EmbedProvider;
  const list: EmbedProvider[] = [pref, pref === "gemini" ? "cloudflare" : "gemini"];
  return list.filter((p) => upstream(p).configured && (p !== "cloudflare" || !!CONFIG.cloudflareAccountId));
}

let activeProvider: EmbedProvider | null = null;

async function embedWith(p: EmbedProvider, inputs: string[]): Promise<number[][]> {
  const u = upstream(p);
  if (p === "gemini") {
    const r = await xfetch(`${u.base}/v1beta/openai/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json", ...u.headers },
      body: JSON.stringify({ model: CONFIG.geminiEmbedModel, input: inputs, dimensions: CONFIG.embedDims }),
    });
    if (!r.ok) throw new Error(`gemini embed ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j: any = await r.json();
    return j.data.map((d: any) => normalize(d.embedding));
  }
  const r = await xfetch(`${u.base}/client/v4/accounts/${CONFIG.cloudflareAccountId}/ai/run/@cf/baai/bge-base-en-v1.5`, {
    method: "POST",
    headers: { "content-type": "application/json", ...u.headers },
    body: JSON.stringify({ text: inputs }),
  });
  if (!r.ok) throw new Error(`cloudflare embed ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return j.result.data.map((v: number[]) => normalize(v));
}

function normalize(v: number[]) {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

/** Query and documents must use the same model; we pin to whichever provider embedded the catalogue. */
async function storedProvider(): Promise<EmbedProvider | null> {
  if (activeProvider) return activeProvider;
  await q(`CREATE TABLE IF NOT EXISTS app_meta (k text PRIMARY KEY, v text NOT NULL)`);
  const row = (await q(`SELECT v FROM app_meta WHERE k='embed_provider'`))[0];
  activeProvider = (row?.v as EmbedProvider) || null;
  return activeProvider;
}

const qCache = new Map<string, number[]>();
export async function embedQuery(text: string): Promise<number[] | null> {
  const p = await storedProvider();
  if (!p || !providers().includes(p)) return null;
  const key = text.toLowerCase().trim();
  if (qCache.has(key)) return qCache.get(key)!;
  const [v] = await embedWith(p, [key]);
  if (qCache.size > 500) qCache.clear();
  qCache.set(key, v);
  return v;
}

const dishDoc = (d: any) =>
  `${d.name}. ${d.cuisine} dish from ${d.r_name}. ${d.veg_type === "veg" ? "Vegetarian" : d.veg_type === "egg" ? "Contains egg" : "Non-vegetarian"}` +
  `${d.jain_friendly ? ", Jain-friendly" : ""}. Spice ${d.spice_level}/5${d.spice_level >= 4 ? " (spicy)" : d.spice_level <= 2 ? " (mild)" : ""}.` +
  ` Price ₹${d.price}. ${d.allergens?.length ? "Allergens: " + d.allergens.join(", ") : "No listed allergens"}.`;

let running = false;
export const embedStatus = { state: "idle" as string, done: 0, total: 0, provider: null as string | null, error: null as string | null };

/** Embed any dishes that don't have a vector yet (idempotent, resumable, runs in background). */
export async function ensureEmbeddings() {
  if (running) return embedStatus;
  const ps = providers();
  if (!ps.length) {
    embedStatus.state = "disabled (no embedding provider configured; keyword retrieval only)";
    return embedStatus;
  }
  running = true;
  try {
    let p = (await storedProvider()) || ps[0];
    if (!ps.includes(p)) p = ps[0];
    const missing = await q(
      `SELECT d.id,d.name,d.veg_type,d.jain_friendly,d.spice_level,d.allergens,d.price,r.cuisine,r.name AS r_name
         FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.embedding IS NULL ORDER BY d.id`,
    );
    embedStatus.total = missing.length;
    embedStatus.done = 0;
    embedStatus.provider = p;
    embedStatus.state = missing.length ? "embedding" : "ready";
    // Dish names repeat across restaurants; embed unique docs once.
    for (let i = 0; i < missing.length; i += 96) {
      const chunk = missing.slice(i, i + 96);
      let vs: number[][] = [];
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          vs = await embedWith(p, chunk.map(dishDoc));
          break;
        } catch (e: any) {
          if (attempt === 3) throw e;
          await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
        }
      }
      await q(
        `UPDATE dishes d SET embedding = x.e::vector FROM jsonb_to_recordset($1::jsonb) AS x(id text, e text) WHERE d.id = x.id`,
        [JSON.stringify(chunk.map((d, j) => ({ id: d.id, e: vec(vs[j]) })))],
      );
      embedStatus.done += chunk.length;
    }
    await q(`INSERT INTO app_meta (k,v) VALUES ('embed_provider',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v`, [p]);
    activeProvider = p;
    embedStatus.state = "ready";
  } catch (e: any) {
    embedStatus.state = "error";
    embedStatus.error = String(e?.message || e).slice(0, 300);
    console.error("[rag]", embedStatus.error);
  } finally {
    running = false;
  }
  return embedStatus;
}
