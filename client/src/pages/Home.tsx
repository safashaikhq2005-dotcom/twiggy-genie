import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Clock, Sparkles, CloudRain, Sun, Leaf, Star, Timer, ArrowRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import type { Restaurant } from "@/lib/types";
import { CUISINE_IMG, rupee } from "@/lib/types";
import { Rating } from "@/components/twiggy/bits";
import { askGenie } from "@/components/twiggy/Genie";

const CUISINES = Object.keys(CUISINE_IMG);

function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date())) % 24;
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function RestaurantCard({ r }: { r: Restaurant }) {
  return (
    <Link href={`/r/${r.id}`} className={`group block overflow-hidden rounded-xl border border-border bg-card transition-shadow hover:shadow-md ${r.is_open ? "" : "opacity-70"}`} data-testid={`card-restaurant-${r.id}`}>
      <div className="relative aspect-[4/3] overflow-hidden">
        <img src={`img/${CUISINE_IMG[r.cuisine]}.jpg`} alt={`${r.cuisine} dishes`} loading="lazy" className={`h-full w-full object-cover transition-transform duration-500 group-hover:scale-105 ${r.is_open ? "" : "grayscale"}`} />
        <span className={`absolute left-3 top-3 rounded-full px-2.5 py-1 text-[12px] font-medium ${r.is_open ? "bg-card/95 text-foreground" : "bg-[hsl(var(--ink))] text-white"}`}>{r.is_open ? `${r.eta_minutes} min` : "Closed now"}</span>
      </div>
      <div className="space-y-1 p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-semibold leading-snug">{r.name}</h3>
          <Rating value={r.rating} />
        </div>
        <p className="text-xs text-muted-foreground">{r.cuisine} · {r.distance_km} km · from {rupee(r.min_price || 0)}</p>
      </div>
    </Link>
  );
}

export default function Home() {
  const { user } = useAuth();
  const { data: list, isLoading } = useQuery<Restaurant[]>({ queryKey: ["/api/restaurants"] });
  const { data: sug } = useQuery<any>({ queryKey: ["/api/suggestions"], staleTime: 10 * 60_000 });
  const { data: usual } = useQuery<any>({ queryKey: ["/api/usual"] });
  const [cuisine, setCuisine] = useState<string | null>(null);
  const [fast, setFast] = useState(false);
  const [top, setTop] = useState(false);
  const [openOnly, setOpenOnly] = useState(true);
  const [ask, setAsk] = useState("");

  const shown = useMemo(() => (list || []).filter((r) => (!cuisine || r.cuisine === cuisine) && (!fast || (r.eta_minutes || 99) <= 30) && (!top || r.rating >= 4.3) && (!openOnly || r.is_open)), [list, cuisine, fast, top, openOnly]);
  const u0 = usual?.usual?.[0];
  const chip = (on: boolean) => `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:border-primary"}`;

  return (
    <div>
      <section className="relative overflow-hidden">
        <img src="img/hero.jpg" alt="A table of biryani, paneer curry, dosa and naan by candlelight" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-r from-[hsl(var(--ink)/0.92)] via-[hsl(var(--ink)/0.6)] to-[hsl(var(--ink)/0.1)]" />
        <div className="relative px-5 py-12 md:px-10 md:py-16">
          <p className="text-sm text-[hsl(var(--saffron))]">{greeting()}, {user?.name.split(" ")[0]}</p>
          <h1 className="font-display mt-2 max-w-xl text-[clamp(1.75rem,1.2rem+1.6vw,2.5rem)] font-bold leading-tight text-[hsl(40_40%_96%)]">What would you like tonight?</h1>
          <form className="mt-6 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); if (ask.trim()) { askGenie(ask); setAsk(""); } }}>
            <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="e.g. spicy veg under ₹300 in 30 minutes" className="h-12 min-w-0 flex-1 rounded-full border border-white/20 bg-white/95 px-5 text-sm text-foreground outline-none focus:ring-2 focus:ring-[hsl(var(--saffron))]" data-testid="input-hero-ask" />
            <button className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary/90" data-testid="button-hero-ask"><Sparkles className="h-4 w-4" />Ask Genie</button>
          </form>
          <p className="mt-3 text-xs text-white/65">Genie checks your {user?.diet} diet{user?.allergens.length ? ` and ${user.allergens.join(", ")} allergies` : ""} and always shows the cart before ordering.</p>
        </div>
      </section>

      <div className="space-y-10 px-4 py-8 md:px-8">
        {(sug || u0) && (
          <section className="grid gap-4 md:grid-cols-2">
            {sug && (
              <div className="rounded-xl border border-border bg-card p-5">
                <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">{sug.weather?.raining ? <CloudRain className="h-4 w-4" /> : <Sun className="h-4 w-4" />}Right now · {sug.slot}</div>
                <p className="mt-2 text-sm">{sug.reason}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {sug.picks.flatMap((r: any) => r.matching_dishes.map((d: any) => ({ ...d, r }))).filter((d: any, i: number, a: any[]) => a.findIndex((x: any) => x.name.split(" (")[0] === d.name.split(" (")[0]) === i).slice(0, 4).map((d: any) => ((r: any) => (
                    <button key={d.id} onClick={() => askGenie(`I'd like the ${d.name} from ${r.name}`)} className="rounded-full bg-accent px-3 py-1.5 text-left text-xs hover:bg-primary hover:text-primary-foreground" data-testid={`button-suggestion-${d.id}`}>{d.name} · {rupee(d.price)}</button>
                  ))(d.r))}
                </div>
              </div>
            )}
            {u0 && (
              <div className="rounded-xl border border-border bg-card p-5">
                <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Your usual</div>
                <p className="mt-2 text-sm">{u0.typical_quantity}× {u0.name} from <strong>{u0.restaurant_name}</strong>, ordered {u0.times_ordered} time{u0.times_ordered > 1 ? "s" : ""}.</p>
                <button onClick={() => askGenie(`My usual from ${u0.restaurant_name}, please`)} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline" data-testid="button-usual">Order it again <ArrowRight className="h-4 w-4" /></button>
              </div>
            )}
          </section>
        )}

        <section>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-[clamp(1.5rem,1.2rem+1.25vw,2rem)] font-bold">Kitchens in {user?.city}</h2>
              <p className="text-sm text-muted-foreground">{shown.length} of {list?.length || 20} restaurants · ETA is prep time plus distance</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={chip(fast)} onClick={() => setFast(!fast)} aria-pressed={fast} data-testid="filter-fast"><Timer className="h-3.5 w-3.5" />Under 30 min</button>
              <button className={chip(top)} onClick={() => setTop(!top)} aria-pressed={top} data-testid="filter-rating"><Star className="h-3.5 w-3.5" />4.3+</button>
              <button className={chip(openOnly)} onClick={() => setOpenOnly(!openOnly)} aria-pressed={openOnly} data-testid="filter-open"><Clock className="h-3.5 w-3.5" />Open now</button>
            </div>
          </div>
          <div className="scroll-thin -mx-1 mt-4 flex gap-2 overflow-x-auto px-1 pb-1">
            <button className={chip(!cuisine)} onClick={() => setCuisine(null)} data-testid="chip-all"><Leaf className="h-3.5 w-3.5" />All</button>
            {CUISINES.map((c) => <button key={c} className={`${chip(cuisine === c)} flex-none`} onClick={() => setCuisine(cuisine === c ? null : c)} data-testid={`chip-${c}`}>{c}</button>)}
          </div>
          <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {isLoading ? Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="aspect-[4/3.6] rounded-xl" />) : shown.map((r) => <RestaurantCard key={r.id} r={r} />)}
          </div>
          {!isLoading && !shown.length && <p className="py-10 text-center text-sm text-muted-foreground">No kitchens match these filters. Try removing one.</p>}
        </section>
      </div>
    </div>
  );
}
