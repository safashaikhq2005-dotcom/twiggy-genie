import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Check, KeyRound, Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, API_BASE } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { ALLERGEN_LABEL, DIET_LABEL, type Diet } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";

export interface ProfileDraft { name: string; city: string; address: string; diet: Diet; allergens: string[]; budget: number }
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

export function DietAllergenFields({ p, setP }: { p: ProfileDraft; setP: (p: ProfileDraft) => void }) {
  const toggle = (a: string) => setP({ ...p, allergens: p.allergens.includes(a) ? p.allergens.filter((x) => x !== a) : [...p.allergens, a] });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>City</Label>
          <Select value={p.city} onValueChange={(v) => setP({ ...p, city: v })}>
            <SelectTrigger data-testid="select-city"><SelectValue /></SelectTrigger>
            <SelectContent>{CITIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="budget">Usual budget (₹)</Label>
          <Input id="budget" type="number" min={50} step={50} value={p.budget} onChange={(e) => setP({ ...p, budget: Number(e.target.value) })} data-testid="input-budget" />
        </div>
      </div>
      <div className="space-y-1.5"><Label htmlFor="address">Delivery address</Label><Input id="address" value={p.address} placeholder="Flat, street, area" onChange={(e) => setP({ ...p, address: e.target.value })} data-testid="input-address" /></div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Diet</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(DIET_LABEL) as Diet[]).map((d) => (
            <button type="button" key={d} onClick={() => setP({ ...p, diet: d })} aria-pressed={p.diet === d} className={`rounded-full border px-3 py-1.5 text-sm ${p.diet === d ? "border-primary bg-primary text-primary-foreground" : "border-border hover:border-primary"}`} data-testid={`button-diet-${d}`}>{DIET_LABEL[d]}</button>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Allergies</legend>
        <div className="flex flex-wrap gap-2">
          {Object.entries(ALLERGEN_LABEL).map(([a, l]) => (
            <button type="button" key={a} onClick={() => toggle(a)} aria-pressed={p.allergens.includes(a)} className={`rounded-full border px-3 py-1.5 text-sm ${p.allergens.includes(a) ? "border-destructive bg-destructive/10 text-destructive" : "border-border hover:border-primary"}`} data-testid={`button-allergen-${a}`}>{l}</button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Dishes with these never reach your cart, whether you order yourself, through Genie or from another AI assistant.</p>
      </fieldset>
    </div>
  );
}

function CopyBox({ value, label }: { value: string; label: string }) {
  const [ok, setOk] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setOk(true); setTimeout(() => setOk(false), 1500); } catch {} };
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-background p-2">
      <code className="min-w-0 flex-1 truncate text-xs">{value}</code>
      <Button size="sm" variant="ghost" onClick={copy} aria-label={`Copy ${label}`}>{ok ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</Button>
    </div>
  );
}

export default function ProfilePage() {
  const { user, setUser } = useAuth();
  const { toast } = useToast();
  const [p, setP] = useState<ProfileDraft>({ name: user!.name, city: user!.city, address: user!.address, diet: user!.diet, allergens: user!.allergens, budget: user!.budget });
  const [saving, setSaving] = useState(false);
  const [mcpToken, setMcpToken] = useState<string | null>(null);
  const origin = API_BASE || window.location.origin;
  const mcpUrl = `${origin.replace(/\/$/, "")}/mcp`;
  const save = async () => {
    setSaving(true);
    try { setUser(await api("PUT", "/api/me", p)); toast({ title: "Profile saved" }); } catch (e: any) { toast({ title: "Couldn't save", description: e.message, variant: "destructive" }); } finally { setSaving(false); }
  };
  const makeToken = async () => setMcpToken((await api<{ token: string }>("POST", "/api/me/mcp-token")).token);
  const [groupCode, setGroupCode] = useState<string | null>(null);
  const makeGroup = async () => setGroupCode((await api<{ code: string }>("POST", "/api/group")).code);
  const cfg = JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:Bearer ${TWIGGY_TOKEN}"], env: { TWIGGY_TOKEN: mcpToken || "<your token>" } } } }, null, 2);

  return (
    <div className="mx-auto max-w-3xl space-y-10 px-4 py-8 md:px-8">
      <section>
        <h1 className="font-display text-[clamp(1.5rem,1.2rem+1.25vw,2.25rem)] font-bold">Your profile</h1>
        <p className="mt-1 text-sm text-muted-foreground">{user!.email}</p>
        <div className="mt-6 space-y-4 rounded-xl border border-border bg-card p-5">
          <div className="space-y-1.5"><Label htmlFor="pname">Name</Label><Input id="pname" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></div>
          <DietAllergenFields p={p} setP={setP} />
          <Button onClick={save} disabled={saving} data-testid="button-save-profile">{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save profile</Button>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Order from any AI assistant</h2>
        <p className="mt-1 text-sm text-muted-foreground">Twiggy speaks MCP. Connect Claude Desktop, Cursor or MCP Inspector with your personal token; the same safety rules and confirmation step apply.</p>
        <div className="mt-4 space-y-3 rounded-xl border border-border bg-card p-5">
          <div className="space-y-1"><Label>MCP endpoint (Streamable HTTP)</Label><CopyBox value={mcpUrl} label="MCP URL" /></div>
          {mcpToken ? (
            <div className="space-y-1"><Label>Your bearer token (shown once)</Label><CopyBox value={mcpToken} label="token" /></div>
          ) : (
            <Button variant="outline" onClick={makeToken} data-testid="button-mcp-token"><KeyRound className="mr-2 h-4 w-4" />Create an MCP token</Button>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Claude Desktop / Cursor config</summary>
            <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 text-xs">{cfg}</pre>
            <p className="mt-2 text-xs text-muted-foreground">MCP Inspector: transport "Streamable HTTP", URL above, header Authorization: Bearer &lt;token&gt;.</p>
          </details>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Group order</h2>
        <p className="mt-1 text-sm text-muted-foreground">Share a link so friends can add to your cart. Everyone's own allergies are checked too.</p>
        <div className="mt-4 rounded-xl border border-border bg-card p-5">
          {groupCode ? <CopyBox value={`${window.location.origin}${window.location.pathname}#/group/${groupCode}`} label="group link" /> : <Button variant="outline" onClick={makeGroup} data-testid="button-group"><Users className="mr-2 h-4 w-4" />Create a share link</Button>}
        </div>
      </section>
    </div>
  );
}
