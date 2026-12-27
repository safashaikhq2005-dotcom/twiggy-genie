import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import { ArrowLeft, MapPin, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, queryClient } from "@/lib/queryClient";
import type { Order } from "@/lib/types";
import { rupee } from "@/lib/types";
import { OrderStepper, useOrderStream } from "@/components/twiggy/OrderTracker";
import { useToast } from "@/hooks/use-toast";

const STATUS_LABEL: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };

export function OrdersPage() {
  const { data, isLoading } = useQuery<Order[]>({ queryKey: ["/api/orders"], refetchInterval: 15000 });
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <h1 className="font-display text-[clamp(1.5rem,1.2rem+1.25vw,2.25rem)] font-bold">Your orders</h1>
      <div className="mt-6 space-y-3">
        {isLoading && <Skeleton className="h-24 rounded-xl" />}
        {data && !data.length && <p className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">No orders yet. Browse a menu or ask Genie.</p>}
        {data?.map((o) => (
          <Link key={o.order_id} href={`/orders/${o.order_id}`} className="block rounded-xl border border-border bg-card p-4 hover:border-primary" data-testid={`card-order-${o.order_id}`}>
            <div className="flex items-center justify-between gap-3">
              <div><div className="font-medium">{o.restaurant.name}</div><div className="text-xs text-muted-foreground">{o.order_id} · {new Date(o.placed_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</div></div>
              <div className="text-right"><div className="font-semibold tabular-nums">{rupee(o.total)}</div><div className={`text-xs ${o.status === "CANCELLED" ? "text-destructive" : o.status === "DELIVERED" ? "text-muted-foreground" : "text-primary"}`}>{STATUS_LABEL[o.status]}</div></div>
            </div>
            <p className="mt-2 truncate text-xs text-muted-foreground">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const { toast } = useToast();
  const { data: initial } = useQuery<Order>({ queryKey: [`/api/orders/${id}`] });
  const live = useOrderStream(id, initial) || initial;
  const cancel = useMutation({
    mutationFn: () => api<Order>("POST", `/api/orders/${id}/cancel`, { reason: "Cancelled by customer" }),
    onSuccess: (o) => { queryClient.setQueryData([`/api/orders/${id}`], o); queryClient.invalidateQueries({ queryKey: ["/api/orders"] }); toast({ title: "Order cancelled" }); },
    onError: (e: any) => toast({ title: "Can't cancel", description: e.message, variant: "destructive" }),
  });
  if (!live) return <div className="p-8"><Skeleton className="h-64 rounded-xl" /></div>;
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <Link href="/orders" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />All orders</Link>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[clamp(1.5rem,1.2rem+1.25vw,2.25rem)] font-bold">{live.restaurant.name}</h1>
          <p className="text-sm text-muted-foreground">{live.order_id}</p>
        </div>
        <div className="text-right" data-testid="text-order-status">
          <div className="text-lg font-semibold text-primary">{STATUS_LABEL[live.status]}</div>
          {live.status !== "DELIVERED" && live.status !== "CANCELLED" && <div className="text-sm text-muted-foreground">about {live.eta_remaining_minutes} min to go</div>}
        </div>
      </div>
      <div className="mt-6 rounded-xl border border-border bg-card p-5"><OrderStepper order={live} /></div>
      <div className="mt-4 rounded-xl border border-border bg-card p-5">
        <ul className="divide-y divide-border text-sm">
          {live.items.map((i) => <li key={i.dish_id} className="flex justify-between py-2"><span>{i.quantity}× {i.name}</span><span className="tabular-nums">{rupee(i.line_total)}</span></li>)}
        </ul>
        <div className="mt-2 flex justify-between border-t border-border pt-3 font-semibold"><span>Total</span><span className="tabular-nums">{rupee(live.total)}</span></div>
        <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><MapPin className="h-4 w-4" />{live.delivery_address}</p>
      </div>
      {live.can_cancel && <Button variant="outline" className="mt-4" onClick={() => cancel.mutate()} disabled={cancel.isPending} data-testid="button-cancel-order">{cancel.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Cancel order</Button>}
      <p className="mt-6 text-xs text-muted-foreground">Status updates are pushed live. The kitchen simulator runs faster than real time so you can see the full journey.</p>
    </div>
  );
}
