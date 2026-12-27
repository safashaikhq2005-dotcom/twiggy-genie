import { useQuery } from "@tanstack/react-query";
import { useParams, Link } from "wouter";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, queryClient } from "@/lib/queryClient";
import type { Cart, Dish, Restaurant } from "@/lib/types";
import { rupee } from "@/lib/types";
import { VegMark } from "@/components/twiggy/bits";
import { CartLines } from "@/components/twiggy/CartSheet";
import { useToast } from "@/hooks/use-toast";
import { useState } from "react";

export default function GroupPage() {
  const { code } = useParams<{ code: string }>();
  const { toast } = useToast();
  const key = [`/api/group/${code}`];
  const { data, isLoading, error } = useQuery<{ host: string; is_host: boolean; cart: Cart }>({ queryKey: key, refetchInterval: 5000 });
  const rid = data?.cart.restaurant?.id;
  const { data: menu } = useQuery<{ restaurant: Restaurant; dishes: Dish[] }>({ queryKey: [`/api/restaurants/${rid}/menu`], enabled: !!rid });
  const [busy, setBusy] = useState<string | null>(null);
  const add = async (d: Dish) => {
    setBusy(d.id);
    try { await api("POST", `/api/group/${code}/items`, { dish_id: d.id }); queryClient.invalidateQueries({ queryKey: key }); toast({ title: `Added ${d.name}` }); }
    catch (e: any) { toast({ title: "Not added", description: e.message, variant: "destructive" }); }
    finally { setBusy(null); }
  };
  if (isLoading) return <div className="p-8"><Skeleton className="h-64 rounded-xl" /></div>;
  if (error || !data) return <p className="p-8 text-sm text-muted-foreground">This group link has expired or doesn't exist.</p>;
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <div className="flex items-center gap-3"><Users className="h-6 w-6 text-primary" /><h1 className="font-display text-[clamp(1.5rem,1.2rem+1.25vw,2.25rem)] font-bold">{data.is_host ? "Your group cart" : `${data.host}'s group order`}</h1></div>
      <div className="rounded-xl border border-border bg-card p-5">
        {data.cart.items.length ? <><CartLines cart={data.cart} editable={false} /><div className="mt-2 flex justify-between font-semibold"><span>Total</span><span>{rupee(data.cart.total)}</span></div></> : <p className="text-sm text-muted-foreground">The host hasn't picked a restaurant yet. Once they add a dish, you can add yours here.</p>}
        {data.is_host && <p className="mt-3 text-xs text-muted-foreground">Only you can place this order, from your cart.</p>}
      </div>
      {menu && (
        <div>
          <h2 className="text-lg font-semibold">Add from {menu.restaurant.name}</h2>
          <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-card">
            {menu.dishes.filter((d) => d.safe_for_you).map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-4 py-3"><VegMark type={d.veg_type} /><span className="flex-1 text-sm">{d.name}</span><span className="text-sm tabular-nums">{rupee(d.price)}</span><Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => add(d)}>Add</Button></li>
            ))}
          </ul>
        </div>
      )}
      <Link href="/" className="text-sm text-primary hover:underline">Back to kitchens</Link>
    </div>
  );
}
