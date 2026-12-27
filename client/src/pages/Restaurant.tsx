import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useParams, Link } from "wouter";
import { ArrowLeft, Clock, MapPin, ShieldAlert, Plus, Lock, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api, queryClient, ApiError } from "@/lib/queryClient";
import type { Dish, Restaurant, Cart } from "@/lib/types";
import { CUISINE_IMG, rupee } from "@/lib/types";
import { VegMark, Spice, Rating, AllergenTags } from "@/components/twiggy/bits";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";

export function useAddToCart(addPath = "/api/cart/items") {
  const { toast } = useToast();
  return useMutation({
    mutationFn: (v: { dish_id: string; replace_cart?: boolean }) => api<Cart>("POST", addPath, { dish_id: v.dish_id, quantity: 1, replace_cart: v.replace_cart }),
    onSuccess: (c) => { queryClient.setQueryData(["/api/cart"], c); toast({ title: "Added to cart", description: c.items.map((i) => `${i.quantity}× ${i.name}`).join(", ") }); },
  });
}

export default function RestaurantPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { toast } = useToast();
  const [showAll, setShowAll] = useState(false);
  const { data, isLoading } = useQuery<{ restaurant: Restaurant; dishes: Dish[]; hidden_for_safety: number }>({ queryKey: [`/api/restaurants/${id}/menu`] });
  const add = useAddToCart();
  const onAdd = (d: Dish) =>
    add.mutate({ dish_id: d.id }, {
      onError: (e: any) => {
        if (e instanceof ApiError && e.code === "DIFFERENT_RESTAURANT") {
          if (window.confirm("Your cart has dishes from another restaurant. Start a new cart?")) add.mutate({ dish_id: d.id, replace_cart: true });
        } else toast({ title: "Not added", description: e.message, variant: "destructive" });
      },
    });

  if (isLoading || !data) return <div className="space-y-4 p-8"><Skeleton className="h-56 w-full rounded-xl" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>;
  const r = data.restaurant;
  const dishes = showAll ? data.dishes : data.dishes.filter((d) => d.safe_for_you);
  const hidden = data.dishes.filter((d) => !d.safe_for_you).length;

  return (
    <div>
      <section className="relative h-60 overflow-hidden md:h-72">
        <img src={`img/${CUISINE_IMG[r.cuisine]}.jpg`} alt={`${r.cuisine} food`} className={`absolute inset-0 h-full w-full object-cover ${r.is_open ? "" : "grayscale"}`} />
        <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--ink)/0.95)] via-[hsl(var(--ink)/0.4)] to-transparent" />
        <div className="absolute inset-x-0 bottom-0 px-5 pb-6 text-[hsl(40_40%_96%)] md:px-8">
          <Link href="/" className="mb-3 inline-flex items-center gap-1 text-xs text-white/70 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" />All kitchens</Link>
          <h1 className="font-display text-[clamp(1.75rem,1.2rem+1.6vw,2.5rem)] font-bold leading-tight" data-testid="text-restaurant-name">{r.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-white/80">
            <span>{r.cuisine}</span><Rating value={r.rating} />
            <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{r.distance_km} km · {r.travel_minutes} min ride</span>
            <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{r.open_hours}</span>
          </div>
        </div>
      </section>
      <div className="space-y-5 px-4 py-6 md:px-8">
        {!r.is_open && <p className="flex items-center gap-2 rounded-lg bg-[hsl(var(--ink))] p-3 text-sm text-white" data-testid="text-closed"><Lock className="h-4 w-4" />This kitchen is closed right now and can't take orders. You can still browse the menu.</p>}
        <p className="max-w-2xl text-sm text-muted-foreground">
          {r.description_withheld ? <span className="inline-flex items-center gap-1.5"><Info className="h-4 w-4" />The restaurant's description was withheld because it contained instructions aimed at AI assistants.</span> : r.description}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
          <p className="flex items-center gap-2 text-sm"><ShieldAlert className="h-4 w-4 text-primary" />{hidden ? `${hidden} dish${hidden > 1 ? "es" : ""} hidden for your ${user?.diet} diet${user?.allergens.length ? " and allergies" : ""}.` : "Everything here suits your profile."}</p>
          {!!hidden && <label className="flex items-center gap-2 text-sm text-muted-foreground">Show all <Switch checked={showAll} onCheckedChange={setShowAll} data-testid="switch-show-all" /></label>}
        </div>
        <ul className="grid gap-3 lg:grid-cols-2">
          {dishes.map((d) => (
            <li key={d.id} className={`flex gap-4 rounded-xl border border-border bg-card p-4 ${d.safe_for_you ? "" : "opacity-60"}`} data-testid={`row-dish-${d.id}`}>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2"><VegMark type={d.veg_type} />{d.jain_friendly && <span className="rounded bg-accent px-1.5 text-[12px] text-accent-foreground">Jain</span>}<Spice level={d.spice_level} /></div>
                <h3 className="font-medium leading-snug">{d.name}</h3>
                <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="font-semibold text-foreground">{rupee(d.price)}</span><Rating value={d.rating} /><span>{d.prep_minutes} min prep</span></div>
                <AllergenTags list={d.allergens} highlight={user?.allergens} />
                {!d.safe_for_you && <p className="text-xs text-destructive">Not for you: {d.unsafe_reasons?.join(", ")}</p>}
              </div>
              <div className="flex flex-col justify-center">
                <Button size="sm" variant={d.safe_for_you ? "default" : "outline"} disabled={!d.safe_for_you || !r.is_open || add.isPending} onClick={() => onAdd(d)} aria-label={`Add ${d.name}`} data-testid={`button-add-${d.id}`}>
                  <Plus className="mr-1 h-4 w-4" />Add
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
