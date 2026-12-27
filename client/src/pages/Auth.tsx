import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { Logo } from "@/components/twiggy/bits";
import { DietAllergenFields, type ProfileDraft } from "./Profile";

export default function AuthPage() {
  const { signIn } = useAuth();
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [p, setP] = useState<ProfileDraft>({ name: "", city: "Bengaluru", address: "", diet: "veg", allergens: [], budget: 500 });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = mode === "login"
        ? await api<any>("POST", "/api/auth/login", { email, password })
        : await api<any>("POST", "/api/auth/signup", { email, password, ...p });
      signIn(r.token, r.user);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <div className="relative hidden lg:block">
        <img src="img/auth.jpg" alt="A chef finishing a pot of biryani with saffron" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--ink))] via-[hsl(var(--ink)/0.35)] to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-12 text-[hsl(40_40%_96%)]">
          <Logo light />
          <h1 className="font-display mt-6 max-w-lg text-[clamp(2rem,1.2rem+2.5vw,3.25rem)] font-bold leading-[1.05]">A members' table across six cities.</h1>
          <p className="mt-4 max-w-md text-base text-white/75">120 kitchens in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Tell Genie what you're craving; it respects your diet and allergies, and never orders without your yes.</p>
        </div>
      </div>
      <div className="flex items-center justify-center px-5 py-10">
        <form onSubmit={submit} className="w-full max-w-md space-y-5" data-testid="form-auth">
          <div className="lg:hidden"><Logo /></div>
          <div>
            <h2 className="font-display text-2xl font-bold">{mode === "signup" ? "Become a member" : "Welcome back"}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{mode === "signup" ? "Your profile keeps every order safe for you." : "Sign in to your Twiggy table."}</p>
          </div>
          {mode === "signup" && (
            <div className="space-y-1.5"><Label htmlFor="name">Name</Label><Input id="name" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} required data-testid="input-name" /></div>
          )}
          <div className="space-y-1.5"><Label htmlFor="email">Email</Label><Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required data-testid="input-email" /></div>
          <div className="space-y-1.5"><Label htmlFor="pw">Password</Label><Input id="pw" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required data-testid="input-password" /></div>
          {mode === "signup" && <DietAllergenFields p={p} setP={setP} />}
          {err && <p className="rounded-md bg-destructive/10 p-2.5 text-sm text-destructive" data-testid="text-auth-error">{err}</p>}
          <Button type="submit" className="w-full" disabled={busy} data-testid="button-auth-submit">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === "signup" ? "Create account" : "Sign in"}</Button>
          <p className="text-center text-sm text-muted-foreground">
            {mode === "signup" ? "Already a member?" : "New to Twiggy?"}{" "}
            <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setErr(null); }} data-testid="button-switch-auth">{mode === "signup" ? "Sign in" : "Create an account"}</button>
          </p>
        </form>
      </div>
    </div>
  );
}
