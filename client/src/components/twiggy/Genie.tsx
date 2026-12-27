import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Send, Mic, Square, Volume2, VolumeX, Sparkles, ChevronRight, Wrench, CheckCircle2, XCircle, RotateCcw, Loader2, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { API_BASE, authHeaders, api, queryClient } from "@/lib/queryClient";
import type { Cart, Order } from "@/lib/types";
import { rupee } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { OrderStepper, useOrderStream } from "./OrderTracker";
import { useCart } from "./CartSheet";

interface ToolStep { id: string; name: string; args: any; ok?: boolean; summary?: string; ms?: number }
interface Turn { role: "user" | "assistant"; text: string; tools?: ToolStep[]; order?: Order; streaming?: boolean; metrics?: any; error?: boolean; status?: string }

type TtsChoice = "edge" | "cartesia" | "elevenlabs" | "browser";

/** Minimal markdown: **bold**, line breaks and "- " bullets. Text only, never HTML injection. */
function Rich({ text }: { text: string }) {
  const lines = text.split(/\n/);
  return (
    <div className="space-y-1">
      {lines.map((ln, i) => {
        const bullet = /^\s*([-*•]|\d+\.)\s+/.test(ln);
        const body = ln.replace(/^\s*([-*•])\s+/, "");
        const parts = body.split(/(\*\*[^*]+\*\*)/g).map((p, j) => (p.startsWith("**") && p.endsWith("**") ? <strong key={j}>{p.slice(2, -2)}</strong> : <span key={j}>{p}</span>));
        if (!ln.trim()) return <div key={i} className="h-1" />;
        return bullet ? <div key={i} className="flex gap-2 pl-1"><span className="text-primary">•</span><span>{parts}</span></div> : <p key={i}>{parts}</p>;
      })}
    </div>
  );
}

function ToolTrace({ tools }: { tools: ToolStep[] }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return null;
  return (
    <div className="mb-2 rounded-lg border border-border bg-background/60 text-xs">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} data-testid="button-tool-trace">
        <Wrench className="h-3.5 w-3.5" />
        <span className="flex-1">{tools.length} tool call{tools.length > 1 ? "s" : ""}: {tools.map((t) => t.name).join(" → ")}</span>
        <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <ol className="space-y-1.5 border-t border-border px-3 py-2">
          {tools.map((t) => (
            <li key={t.id} className="font-mono text-[12px] leading-5">
              <div className="flex items-center gap-1.5">
                {t.ok === undefined ? <Loader2 className="h-3 w-3 animate-spin" /> : t.ok ? <CheckCircle2 className="h-3 w-3 text-[hsl(var(--veg))]" /> : <XCircle className="h-3 w-3 text-destructive" />}
                <span className="font-semibold">{t.name}</span>
                <span className="truncate text-muted-foreground">({JSON.stringify(t.args)})</span>
                {t.ms !== undefined && <span className="ml-auto text-muted-foreground">{t.ms}ms</span>}
              </div>
              {t.summary && <div className={`pl-4 ${t.ok ? "text-muted-foreground" : "text-destructive"}`}>→ {t.summary}</div>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function LiveOrder({ order }: { order: Order }) {
  const live = useOrderStream(order.order_id, order) || order;
  return (
    <div className="mt-2 rounded-lg border border-border bg-card p-3" data-testid={`chat-order-${order.order_id}`}>
      <div className="mb-2 flex items-center justify-between text-xs">
        <Link href={`/orders/${order.order_id}`} className="font-semibold hover:text-primary">{order.order_id}</Link>
        <span className="text-muted-foreground">{live.status === "DELIVERED" ? "Delivered" : live.status === "CANCELLED" ? "" : `~${live.eta_remaining_minutes} min`}</span>
      </div>
      <OrderStepper order={live} compact />
    </div>
  );
}

function MiniCart({ cart }: { cart: Cart }) {
  if (!cart.items.length) return null;
  return (
    <div className="border-b border-border bg-accent/50 px-4 py-2.5 text-xs" data-testid="genie-live-cart">
      <div className="flex items-center gap-2 font-medium"><ShoppingBag className="h-3.5 w-3.5 text-primary" /> {cart.restaurant?.name} · {cart.item_count} item{cart.item_count > 1 ? "s" : ""} · {rupee(cart.total)}</div>
      <div className="mt-0.5 truncate text-muted-foreground">{cart.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</div>
    </div>
  );
}

/* ------------------------------------------------ voice helpers */
let currentAudio: HTMLAudioElement | null = null;
function speakBrowser(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, ""));
    u.lang = /[\u0900-\u097F]/.test(text) ? "hi-IN" : "en-IN";
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch { /* unsupported */ }
}
async function speak(text: string, provider: TtsChoice) {
  currentAudio?.pause();
  if (provider === "browser") return speakBrowser(text);
  try {
    const r = await fetch(`${API_BASE}/api/voice/tts`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ text, provider }) });
    if (!r.ok) throw new Error("tts");
    const url = URL.createObjectURL(await r.blob());
    currentAudio = new Audio(url);
    await currentAudio.play();
  } catch {
    speakBrowser(text);
  }
}

export const askGenie = (text: string) => window.dispatchEvent(new CustomEvent("genie:ask", { detail: text }));

export function Genie({ compact = false }: { compact?: boolean }) {
  const { user } = useAuth();
  const { data: cart } = useCart();
  const { data: meta } = useQuery<any>({ queryKey: ["/api/meta"], staleTime: Infinity });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [speakOn, setSpeakOn] = useState(false);
  const [tts, setTts] = useState<TtsChoice>("edge");
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recRef = useRef<MediaRecorder | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<{ messages: { role: "user" | "assistant"; content: string }[] }>("GET", "/api/genie/thread")
      .then((r) => setTurns(r.messages.slice(-12).map((m) => ({ role: m.role, text: m.content }))))
      .catch(() => {});
  }, [user?.id]);
  useEffect(() => {
    const h = (e: Event) => send((e as CustomEvent).detail as string);
    window.addEventListener("genie:ask", h);
    return () => window.removeEventListener("genie:ask", h);
  });
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [turns]);

  const patchLast = (fn: (t: Turn) => Turn) => setTurns((ts) => { const c = [...ts]; c[c.length - 1] = fn(c[c.length - 1]); return c; });

  async function send(text: string) {
    const msg = text.trim();
    if (!msg || busy) return;
    setInput("");
    setBusy(true);
    setTurns((t) => [...t, { role: "user", text: msg }, { role: "assistant", text: "", tools: [], streaming: true }]);
    let finalText = "";
    try {
      const res = await fetch(`${API_BASE}/api/genie/chat`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ message: msg }) });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const ev = /^event: (.+)$/m.exec(chunk)?.[1];
          const data = /^data: (.+)$/m.exec(chunk)?.[1];
          if (!ev || !data) continue;
          const d = JSON.parse(data);
          if (ev === "delta") patchLast((t) => ({ ...t, text: t.text + d.text, status: undefined }));
          else if (ev === "status") patchLast((t) => ({ ...t, status: d.message }));
          else if (ev === "tool_call") patchLast((t) => ({ ...t, text: "", tools: [...(t.tools || []), { id: d.id, name: d.name, args: d.args }] }));
          else if (ev === "tool_result") patchLast((t) => ({ ...t, tools: (t.tools || []).map((x) => (x.id === d.id ? { ...x, ok: d.ok, summary: d.summary, ms: d.ms } : x)) }));
          else if (ev === "cart") queryClient.setQueryData(["/api/cart"], d.cart);
          else if (ev === "order") { patchLast((t) => ({ ...t, order: d.order })); queryClient.invalidateQueries({ queryKey: ["/api/orders"] }); queryClient.invalidateQueries({ queryKey: ["/api/cart"] }); }
          else if (ev === "done") { finalText = d.text; patchLast((t) => ({ ...t, text: d.text || t.text, metrics: d.metrics, streaming: false })); }
          else if (ev === "error") patchLast((t) => ({ ...t, text: d.message, error: true, streaming: false }));
        }
      }
    } catch (e: any) {
      patchLast((t) => ({ ...t, text: "I couldn't reach Genie just now. Please try again.", error: true, streaming: false }));
    } finally {
      patchLast((t) => ({ ...t, streaming: false }));
      setBusy(false);
      if (speakOn && finalText) speak(finalText, tts);
    }
  }

  async function toggleMic() {
    if (recording) { recRef.current?.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        setTranscribing(true);
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
          const r = await fetch(`${API_BASE}/api/voice/stt`, { method: "POST", headers: { "Content-Type": blob.type, ...authHeaders() }, body: blob });
          const j = await r.json();
          if (!r.ok) throw new Error(j.message);
          if (j.text) { setSpeakOn(true); send(j.text); }
        } catch (e: any) {
          setTurns((t) => [...t, { role: "assistant", text: `Voice input isn't available right now (${e.message || "error"}). You can type instead.`, error: true }]);
        } finally { setTranscribing(false); }
      };
      recRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setTurns((t) => [...t, { role: "assistant", text: "I need microphone permission to listen. You can type instead.", error: true }]);
    }
  }

  const reset = async () => { await api("DELETE", "/api/genie/thread").catch(() => {}); setTurns([]); };
  const voiceAvail = meta?.voice || {};
  const prompts = [
    "Something spicy under ₹300 that arrives in 30 minutes",
    "Mujhe kuch light aur healthy chahiye dinner ke liye",
    "My usual, please",
    "Where's my order?",
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground"><Sparkles className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-display text-base font-bold leading-5">Genie</div>
          <div className="truncate text-xs text-muted-foreground">Your table-side concierge · {user?.city}</div>
        </div>
        <Button size="icon" variant="ghost" onClick={() => setSpeakOn(!speakOn)} aria-label={speakOn ? "Mute replies" : "Speak replies"} data-testid="button-toggle-speak">
          {speakOn ? <Volume2 className="h-4 w-4 text-primary" /> : <VolumeX className="h-4 w-4" />}
        </Button>
        <Button size="icon" variant="ghost" onClick={reset} aria-label="New conversation" data-testid="button-reset-genie"><RotateCcw className="h-4 w-4" /></Button>
      </div>
      {speakOn && (
        <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs">
          <span className="text-muted-foreground">Voice</span>
          <Select value={tts} onValueChange={(v) => setTts(v as TtsChoice)}>
            <SelectTrigger className="h-7 w-44 text-xs" data-testid="select-tts"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="edge">Edge neural (free)</SelectItem>
              <SelectItem value="cartesia" disabled={!voiceAvail.cartesia}>Cartesia Sonic{voiceAvail.cartesia ? "" : " (not set up)"}</SelectItem>
              <SelectItem value="elevenlabs" disabled={!voiceAvail.elevenlabs}>ElevenLabs{voiceAvail.elevenlabs ? "" : " (not set up)"}</SelectItem>
              <SelectItem value="browser">Browser voice</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {cart && <MiniCart cart={cart} />}
      <div className="scroll-thin flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {!turns.length && (
          <div className="space-y-3 pt-2">
            <p className="text-sm text-muted-foreground">Tell me what you're craving. I know your diet ({user?.diet}), {user?.allergens.length ? `your allergies (${user.allergens.join(", ")})` : "that you have no allergies on file"}, and your budget of {rupee(user?.budget || 500)}. I'll always show you the cart before anything is ordered.</p>
            <div className="flex flex-col gap-2">
              {prompts.map((p) => (
                <button key={p} onClick={() => send(p)} className="rounded-lg border border-border px-3 py-2 text-left text-sm hover:border-primary hover:text-primary" data-testid="button-genie-prompt">{p}</button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="flex justify-end"><div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">{t.text}</div></div>
          ) : (
            <div key={i} className="max-w-[95%]">
              {t.tools && <ToolTrace tools={t.tools} />}
              <div className={`text-sm leading-relaxed ${t.error ? "text-destructive" : ""}`}>
                {t.text ? <Rich text={t.text} /> : t.streaming ? <span className="typing inline-flex gap-1 text-primary"><span>●</span><span>●</span><span>●</span></span> : null}
                {t.status && <p className="mt-1 text-xs text-muted-foreground">{t.status}</p>}
              </div>
              {t.order && <LiveOrder order={t.order} />}
              {t.metrics && !compact && (
                <div className="mt-1 text-[12px] text-muted-foreground">{t.metrics.tool_calls} tools · {(t.metrics.latency_ms / 1000).toFixed(1)}s · {t.metrics.provider}</div>
              )}
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>
      <form className="flex items-end gap-2 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <Button type="button" size="icon" variant={recording ? "destructive" : "outline"} onClick={toggleMic} disabled={transcribing || busy} aria-label={recording ? "Stop recording" : "Speak your order"} data-testid="button-mic">
          {transcribing ? <Loader2 className="h-4 w-4 animate-spin" /> : recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </Button>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
          rows={1}
          placeholder={recording ? "Listening… tap stop when done" : "Ask Genie (English or Hinglish)"}
          className="max-h-32 min-h-[40px] flex-1 resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:border-primary"
          data-testid="input-genie"
        />
        <Button type="submit" size="icon" disabled={busy || !input.trim()} aria-label="Send" data-testid="button-genie-send">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </form>
    </div>
  );
}
