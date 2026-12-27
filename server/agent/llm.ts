/**
 * LLM providers via OpenAI-compatible Chat Completions with tool calling:
 *  - cloudflare: Workers AI @cf/openai/gpt-oss-20b (primary tool caller)
 *  - gemini:     gemini-2.5-flash (fallback, also free tier)
 * Streams text deltas when the provider supports it; falls back to non-streaming.
 */
import { CONFIG, upstream, xfetch } from "../lib/config";

export type Msg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string; name?: string };
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export interface ToolDef { type: "function"; function: { name: string; description: string; parameters: any } }
export type ProviderName = "cloudflare" | "gemini";

export interface ChatResult { content: string; tool_calls: ToolCall[]; usage: { prompt_tokens: number; completion_tokens: number }; provider: ProviderName; model: string }

export function availableProviders(): ProviderName[] {
  const out: ProviderName[] = [];
  if (upstream("cloudflare").configured && CONFIG.cloudflareAccountId) out.push("cloudflare");
  if (upstream("gemini").configured) out.push("gemini");
  return out;
}

function endpoint(p: ProviderName) {
  const u = upstream(p);
  if (p === "cloudflare") return { url: `${u.base}/client/v4/accounts/${CONFIG.cloudflareAccountId}/ai/v1/chat/completions`, headers: u.headers, model: CONFIG.cloudflareModel };
  return { url: `${u.base}/v1beta/openai/chat/completions`, headers: u.headers, model: CONFIG.geminiModel };
}

async function callOnce(p: ProviderName, messages: Msg[], tools: ToolDef[], onDelta?: (t: string) => void, stream = true): Promise<ChatResult> {
  const ep = endpoint(p);
  const body: any = { model: ep.model, messages, tools, tool_choice: "auto", temperature: 0.2, max_tokens: 1200 };
  if (p === "gemini") body.reasoning_effort = "low";
  if (p === "cloudflare") body.reasoning_effort = "low";
  if (stream) { body.stream = true; body.stream_options = { include_usage: true }; }
  const r = await xfetch(ep.url, { method: "POST", headers: { "content-type": "application/json", ...ep.headers }, body: JSON.stringify(body), timeoutMs: 60000 });
  if (!r.ok) {
    const t = await r.text();
    throw Object.assign(new Error(`${p} ${r.status}: ${t.slice(0, 300)}`), { status: r.status });
  }
  const ct = r.headers.get("content-type") || "";
  if (!stream || !ct.includes("event-stream")) {
    const j: any = await r.json();
    const m = j.choices?.[0]?.message || {};
    const content = m.content || "";
    if (content && onDelta) onDelta(content);
    return { content, tool_calls: normalizeCalls(m.tool_calls || []), usage: { prompt_tokens: j.usage?.prompt_tokens || 0, completion_tokens: j.usage?.completion_tokens || 0 }, provider: p, model: ep.model };
  }
  // SSE parse
  let content = "";
  const calls: Record<number, ToolCall> = {};
  let usage = { prompt_tokens: 0, completion_tokens: 0 };
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.usage) usage = { prompt_tokens: j.usage.prompt_tokens || 0, completion_tokens: j.usage.completion_tokens || 0 };
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      if (d.content) { content += d.content; onDelta?.(d.content); }
      for (const tc of d.tool_calls || []) {
        const idx = tc.index ?? Object.keys(calls).length;
        const cur = calls[idx] || { id: tc.id || `call_${idx}_${Date.now()}`, type: "function", function: { name: "", arguments: "" } };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (tc.function?.arguments) cur.function.arguments += typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments);
        calls[idx] = cur;
      }
    }
  }
  return { content, tool_calls: normalizeCalls(Object.values(calls)), usage, provider: p, model: ep.model };
}

function normalizeCalls(calls: any[]): ToolCall[] {
  return calls
    .filter((c) => c?.function?.name)
    .map((c, i) => ({ id: c.id || `call_${i}_${Date.now()}`, type: "function" as const, function: { name: c.function.name, arguments: typeof c.function.arguments === "string" ? c.function.arguments || "{}" : JSON.stringify(c.function.arguments || {}) } }));
}

/** Try preferred provider (streaming, then non-streaming), then the other provider. */
export async function chat(messages: Msg[], tools: ToolDef[], opts: { prefer?: ProviderName; onDelta?: (t: string) => void; onFallback?: (msg: string) => void } = {}): Promise<ChatResult> {
  const avail = availableProviders();
  if (!avail.length) throw new Error("No LLM configured. Set Cloudflare (CLOUDFLARE_API_KEY + CLOUDFLARE_ACCOUNT_ID) or GEMINI_API_KEY.");
  const prefer = opts.prefer && avail.includes(opts.prefer) ? opts.prefer : avail.includes(CONFIG.agentProvider) ? CONFIG.agentProvider : avail[0];
  const order = [prefer, ...avail.filter((p) => p !== prefer)];
  let lastErr: any;
  for (const p of order) {
    for (const stream of [true, false]) {
      let emitted = false;
      try {
        return await callOnce(p, messages, tools, (t) => { emitted = true; opts.onDelta?.(t); }, stream);
      } catch (e: any) {
        lastErr = e;
        if (emitted) throw e; // partial output already shown; don't duplicate
        opts.onFallback?.(`${p}${stream ? " (stream)" : ""} failed: ${String(e.message).slice(0, 120)}`);
        if (e.status === 401 || e.status === 403) break; // auth problem: skip to next provider
      }
    }
  }
  throw lastErr;
}
