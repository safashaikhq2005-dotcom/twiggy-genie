/**
 * Voice ordering.
 *  STT: Groq whisper-large-v3-turbo (free tier), handles English, Hindi and Hinglish.
 *  STT fallback: Deepgram nova-3.
 *  TTS: cartesia (Sonic), elevenlabs, edge (free Microsoft neural voices, no key);
 *       the browser's speechSynthesis runs client-side as the last fallback.
 */
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { CONFIG, upstream, xfetch, env } from "../lib/config";

export async function transcribe(audio: Buffer, mime: string, language?: string) {
  const u = upstream("groq");
  if (!u.configured) throw Object.assign(new Error("Speech-to-text is not configured (GROQ_API_KEY)."), { status: 503 });
  const ext = mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("wav") ? "wav" : "webm";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: mime || "audio/webm" }), `speech.${ext}`);
  form.append("model", CONFIG.groqSttModel);
  form.append("response_format", "json");
  form.append("temperature", "0");
  // Hint the domain + Hinglish so food words transcribe well
  form.append("prompt", "Food order on Twiggy. Biryani, paneer, dosa, idli, thali, chaat, Jain, veg, non-veg, rupees. Hinglish okay.");
  if (language && /^[a-z]{2}$/.test(language)) form.append("language", language);
  const r = await xfetch(`${u.base}/openai/v1/audio/transcriptions`, { method: "POST", headers: u.headers, body: form as any, timeoutMs: 30000 });
  if (!r.ok) throw Object.assign(new Error(`Groq STT ${r.status}: ${(await r.text()).slice(0, 200)}`), { status: 502 });
  const j: any = await r.json();
  return { text: String(j.text || "").trim(), model: CONFIG.groqSttModel };
}

/** Deepgram nova-3 (multilingual) - used when Groq is missing or fails. */
async function deepgramStt(audio: Buffer, mime: string) {
  const u = upstream("deepgram");
  if (!u.configured) throw new Error("Deepgram not configured");
  const r = await xfetch(`${u.base}/v1/listen?model=nova-3&smart_format=true&language=multi`, { method: "POST", headers: { ...u.headers, "Content-Type": mime || "audio/webm" }, body: new Uint8Array(audio) as any, timeoutMs: 30000 });
  if (!r.ok) throw new Error(`Deepgram STT ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const j: any = await r.json();
  return { text: String(j.results?.channels?.[0]?.alternatives?.[0]?.transcript || "").trim(), model: "deepgram-nova-3" };
}

export async function transcribeAny(audio: Buffer, mime: string, language?: string) {
  const errors: string[] = [];
  if (upstream("groq").configured) {
    try { return await transcribe(audio, mime, language); } catch (e: any) { errors.push(String(e.message).slice(0, 120)); }
  }
  if (upstream("deepgram").configured) {
    try { return await deepgramStt(audio, mime); } catch (e: any) { errors.push(String(e.message).slice(0, 120)); }
  }
  throw Object.assign(new Error(errors.length ? "Speech-to-text failed: " + errors.join("; ") : "Speech-to-text is not configured (GROQ_API_KEY or DEEPGRAM_API_KEY)."), { status: errors.length ? 502 : 503 });
}

export type TtsProvider = "edge" | "cartesia" | "elevenlabs";

export const VOICES = {
  edge: [
    { id: "en-IN-NeerjaExpressiveNeural", label: "Neerja (English, India)" },
    { id: "en-IN-PrabhatNeural", label: "Prabhat (English, India)" },
    { id: "hi-IN-SwaraNeural", label: "Swara (Hindi)" },
    { id: "hi-IN-MadhurNeural", label: "Madhur (Hindi)" },
  ],
  cartesia: [{ id: env("CARTESIA_VOICE_ID", "9626c31c-bec5-4cca-baa8-f8ba9e84c8bc"), label: "Twiggy voice (Cartesia Sonic)" }],
  elevenlabs: [
    { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel" },
    { id: "pNInz6obpgDQGcFmaJgB", label: "Adam" },
  ],
};

export function ttsAvailability() {
  return {
    edge: true,
    cartesia: upstream("cartesia").configured,
    elevenlabs: upstream("elevenlabs").configured,
    browser: true,
    stt: upstream("groq").configured || upstream("deepgram").configured,
  };
}

const clean = (t: string) =>
  String(t || "")
    .replace(/[*_`#>|]/g, " ")
    .replace(/\bR(\d{3})\b/g, "")
    .replace(/\bD(\d{4})\b/g, "")
    .replace(/₹\s?(\d+)/g, "$1 rupees")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 900);

const xmlEsc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const isDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);

async function edgeTts(text: string, voice?: string): Promise<{ audio: Buffer; mime: string }> {
  const v = voice || (isDevanagari(text) ? "hi-IN-SwaraNeural" : "en-IN-NeerjaExpressiveNeural");
  const tts = new MsEdgeTTS();
  await tts.setMetadata(v, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(xmlEsc(text));
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const to = setTimeout(() => reject(new Error("edge tts timeout")), 20000);
    audioStream.on("data", (d: Buffer) => chunks.push(d));
    audioStream.on("close", () => { clearTimeout(to); resolve(); });
    audioStream.on("error", (e: any) => { clearTimeout(to); reject(e); });
  });
  tts.close();
  const audio = Buffer.concat(chunks);
  if (!audio.length) throw new Error("edge tts returned no audio");
  return { audio, mime: "audio/mpeg" };
}

async function cartesiaTts(text: string, voice?: string) {
  const u = upstream("cartesia");
  if (!u.configured) throw new Error("Cartesia not configured");
  const body = { model_id: env("CARTESIA_MODEL", "sonic-2"), transcript: text, voice: { mode: "id", id: voice || VOICES.cartesia[0].id }, output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 }, language: isDevanagari(text) ? "hi" : "en" };
  const r = await xfetch(`${u.base}/tts/bytes`, { method: "POST", headers: { ...u.headers, "Cartesia-Version": "2025-04-16", "content-type": "application/json" }, body: JSON.stringify(body), timeoutMs: 25000 });
  if (!r.ok) throw new Error(`Cartesia TTS ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return { audio: Buffer.from(await r.arrayBuffer()), mime: "audio/mpeg" };
}

async function elevenTts(text: string, voice?: string) {
  const u = upstream("elevenlabs");
  if (!u.configured) throw new Error("ElevenLabs not configured");
  const r = await xfetch(`${u.base}/v1/text-to-speech/${voice || VOICES.elevenlabs[0].id}?output_format=mp3_44100_128`, { method: "POST", headers: { ...u.headers, "content-type": "application/json" }, body: JSON.stringify({ text, model_id: env("ELEVENLABS_MODEL", "eleven_flash_v2_5") }), timeoutMs: 25000 });
  if (!r.ok) throw new Error(`ElevenLabs TTS ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return { audio: Buffer.from(await r.arrayBuffer()), mime: "audio/mpeg" };
}

/** Synthesize with the requested provider, falling back edge -> (client uses browser speechSynthesis). */
export async function synthesize(text: string, provider: TtsProvider = "edge", voice?: string) {
  const t = clean(text);
  if (!t) throw Object.assign(new Error("Nothing to say"), { status: 400 });
  const chain: TtsProvider[] = [provider, ...(["edge", "cartesia", "elevenlabs"] as TtsProvider[]).filter((p) => p !== provider)];
  const errors: string[] = [];
  for (const p of chain) {
    try {
      const fn = { edge: edgeTts, cartesia: cartesiaTts, elevenlabs: elevenTts }[p];
      const out = await fn(t, p === provider ? voice : undefined);
      return { ...out, provider: p, fallback_errors: errors };
    } catch (e: any) {
      errors.push(`${p}: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  throw Object.assign(new Error("All server TTS providers failed: " + errors.join("; ")), { status: 502 });
}
