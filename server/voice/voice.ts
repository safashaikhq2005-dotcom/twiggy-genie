/**
 * Voice ordering.
 *  STT: Groq whisper-large-v3-turbo (free tier), handles English, Hindi and Hinglish.
 *  TTS: edge (free Microsoft Edge neural voices, no key), azure (Speech F0 free tier),
 *       sarvam (Indian voices, free credits). The 4th option, the browser's
 *       speechSynthesis, runs client-side and is the final fallback.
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

export type TtsProvider = "edge" | "azure" | "sarvam";

export const VOICES = {
  edge: [
    { id: "en-IN-NeerjaExpressiveNeural", label: "Neerja (English, India)" },
    { id: "en-IN-PrabhatNeural", label: "Prabhat (English, India)" },
    { id: "hi-IN-SwaraNeural", label: "Swara (Hindi)" },
    { id: "hi-IN-MadhurNeural", label: "Madhur (Hindi)" },
  ],
  azure: [
    { id: "en-IN-NeerjaNeural", label: "Neerja (English, India)" },
    { id: "hi-IN-SwaraNeural", label: "Swara (Hindi)" },
  ],
  sarvam: [
    { id: "anushka", label: "Anushka" },
    { id: "abhilash", label: "Abhilash" },
    { id: "manisha", label: "Manisha" },
    { id: "karun", label: "Karun" },
  ],
};

export function ttsAvailability() {
  return {
    edge: true,
    azure: upstream("azure").configured,
    sarvam: upstream("sarvam").configured,
    browser: true,
    stt: upstream("groq").configured,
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

async function azureTts(text: string, voice?: string) {
  const u = upstream("azure");
  if (!u.configured) throw new Error("Azure TTS not configured");
  const v = voice || (isDevanagari(text) ? "hi-IN-SwaraNeural" : "en-IN-NeerjaNeural");
  const lang = v.slice(0, 5);
  const ssml = `<speak version='1.0' xml:lang='${lang}'><voice name='${v}'>${xmlEsc(text)}</voice></speak>`;
  const r = await xfetch(`${u.base}/cognitiveservices/v1`, {
    method: "POST",
    headers: { ...u.headers, "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3", "User-Agent": "twiggy-genie" },
    body: ssml,
    timeoutMs: 20000,
  });
  if (!r.ok) throw new Error(`Azure TTS ${r.status}`);
  return { audio: Buffer.from(await r.arrayBuffer()), mime: "audio/mpeg" };
}

async function sarvamTts(text: string, voice?: string) {
  const u = upstream("sarvam");
  if (!u.configured) throw new Error("Sarvam TTS not configured");
  const body = {
    text: text.slice(0, 1500),
    target_language_code: isDevanagari(text) ? "hi-IN" : "en-IN",
    speaker: voice || env("SARVAM_SPEAKER", "anushka"),
    model: env("SARVAM_MODEL", "bulbul:v2"),
  };
  const r = await xfetch(`${u.base}/text-to-speech`, { method: "POST", headers: { ...u.headers, "content-type": "application/json" }, body: JSON.stringify(body), timeoutMs: 25000 });
  if (!r.ok) throw new Error(`Sarvam TTS ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const j: any = await r.json();
  const b64 = j.audios?.[0];
  if (!b64) throw new Error("Sarvam returned no audio");
  return { audio: Buffer.from(b64, "base64"), mime: "audio/wav" };
}

/** Synthesize with the requested provider, falling back edge -> (client uses browser speechSynthesis). */
export async function synthesize(text: string, provider: TtsProvider = "edge", voice?: string) {
  const t = clean(text);
  if (!t) throw Object.assign(new Error("Nothing to say"), { status: 400 });
  const chain: TtsProvider[] = [provider, ...(["edge", "sarvam", "azure"] as TtsProvider[]).filter((p) => p !== provider)];
  const errors: string[] = [];
  for (const p of chain) {
    try {
      const fn = p === "edge" ? edgeTts : p === "azure" ? azureTts : sarvamTts;
      const out = await fn(t, p === provider ? voice : undefined);
      return { ...out, provider: p, fallback_errors: errors };
    } catch (e: any) {
      errors.push(`${p}: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  throw Object.assign(new Error("All server TTS providers failed: " + errors.join("; ")), { status: 502 });
}
