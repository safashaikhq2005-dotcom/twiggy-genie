/**
 * Central configuration + upstream HTTP helper.
 *
 * Every third-party API (Gemini, Groq, Cloudflare Workers AI, Neon, Cartesia, ElevenLabs, Deepgram)
 * goes through `upstream(name)`, which supports two auth modes:
 *   1. Direct:  <NAME>_API_KEY is set -> we add the provider's normal auth header.
 *   2. Proxied: <NAME>_BASE_URL + <NAME>_PROXY_TOKEN are set -> requests go to a
 *      credential-injecting proxy that adds the real secret (used on our host so
 *      the app process never sees raw keys).
 */
import { ProxyAgent } from "undici";

export const env = (k: string, d = ""): string => (process.env[k] ?? d).trim();
export const envNum = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== undefined && process.env[k] !== "" ? v : d;
};

export const CONFIG = {
  port: envNum("PORT", 5000),
  /** order-status simulator speed: 1 = real time, 6 = a 30 min ETA finishes in 5 min */
  simSpeed: envNum("SIM_SPEED", 6),
  confirmationTtlSec: envNum("CONFIRMATION_TTL_SEC", 600),
  highValueThreshold: envNum("HIGH_VALUE_THRESHOLD", 2000),
  sessionTtlDays: envNum("SESSION_TTL_DAYS", 30),
  cloudflareAccountId: env("CLOUDFLARE_ACCOUNT_ID") || env("CF_ACCOUNT_ID"),
  cloudflareModel: env("CLOUDFLARE_MODEL", "@cf/openai/gpt-oss-20b"),
  geminiModel: env("GEMINI_MODEL", "gemini-2.5-flash"),
  geminiEmbedModel: env("GEMINI_EMBED_MODEL", "gemini-embedding-001"),
  embedDims: 768,
  groqSttModel: env("GROQ_STT_MODEL", "whisper-large-v3-turbo"),
  agentProvider: env("AGENT_PROVIDER", "cloudflare") as "cloudflare" | "gemini",
};

type Provider = "gemini" | "groq" | "cloudflare" | "cartesia" | "elevenlabs" | "deepgram";

const DEFAULT_BASE: Record<Provider, () => string> = {
  gemini: () => "https://generativelanguage.googleapis.com",
  groq: () => "https://api.groq.com",
  cloudflare: () => "https://api.cloudflare.com",
  cartesia: () => "https://api.cartesia.ai",
  elevenlabs: () => "https://api.elevenlabs.io",
  deepgram: () => "https://api.deepgram.com",
};

const KEY_HEADER: Record<Provider, (k: string) => Record<string, string>> = {
  gemini: (k) => ({ "x-goog-api-key": k }),
  groq: (k) => ({ Authorization: `Bearer ${k}` }),
  cloudflare: (k) => ({ Authorization: `Bearer ${k}` }),
  cartesia: (k) => ({ "X-API-Key": k }),
  elevenlabs: (k) => ({ "xi-api-key": k }),
  deepgram: (k) => ({ Authorization: `Token ${k}` }),
};

export function upstream(p: Provider): { base: string; headers: Record<string, string>; configured: boolean } {
  const U = p.toUpperCase();
  const proxyBase = env(`${U}_BASE_URL`);
  const proxyToken = env(`${U}_PROXY_TOKEN`);
  const key = env(`${U}_API_KEY`);
  if (proxyBase) {
    return { base: proxyBase.replace(/\/$/, ""), headers: proxyToken ? { "x-api-key": proxyToken } : {}, configured: true };
  }
  const base = DEFAULT_BASE[p]();
  // HOSTED_CREDENTIAL_PROXY=1 means an outbound proxy injects auth (local dev in our sandbox).
  const viaHttpsProxy = env("HOSTED_CREDENTIAL_PROXY") === "1" && !!process.env.HTTPS_PROXY;
  return { base, headers: key ? KEY_HEADER[p](key) : {}, configured: !!base && (!!key || viaHttpsProxy) };
}

/* ---------- optional HTTPS proxy for selected hosts (dev only) ---------- */
let proxyAgent: ProxyAgent | null = null;
const proxiedHosts = new Set(env("PROXIED_HOSTS").split(",").map((s) => s.trim()).filter(Boolean));
if (process.env.HTTPS_PROXY && proxiedHosts.size) proxyAgent = new ProxyAgent(process.env.HTTPS_PROXY);

/** fetch() that routes only credential hosts through HTTPS_PROXY when configured */
export async function xfetch(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 45000, ...rest } = init;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const host = new URL(url).hostname;
    const opts: any = { ...rest, signal: rest.signal ?? ctrl.signal };
    if (proxyAgent && [...proxiedHosts].some((h) => host === h || host.endsWith("." + h))) opts.dispatcher = proxyAgent;
    return await fetch(url, opts);
  } finally {
    clearTimeout(t);
  }
}
