import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Minus, Plus, Trash2, AlertTriangle, MapPin, Clock, Loader2, ShieldCheck } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { api, queryClient, ApiError } from "@/lib/queryClient";
import type { Cart, Preview, Order } from "@/lib/types";
import { rupee } from "@/lib/types";
import { VegMark } from "./bits";
import { useToast } from "@/hooks/use-toast";

export function useCart() {
  return useQuery<Cart>({ queryKey: ["/api/cart"], staleTime: 5_000 });
}

export function CartLines({ cart, editable = true }: { cart: Cart; editable?: boolean }) {
  const upd = useMutation({
    mutationFn: ({ id, qty }: { id: string; qty: number }) => api<Cart>("PATCH", `/api/cart/items/${id}`, { quantity: qty }),
    onSuccess: (c) => queryClient.setQueryData(["/api/cart"], c),
  });
  return (
    <ul className="divide-y divide-border">
      {cart.items.map((i) => (
        <li key={i.dish_id} className="flex items-center gap-3 py-3" data-testid={`cart-line-${i.dish_id}`}>
          <VegMark type={i.veg_type} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{i.name}</div>
            <div className="text-xs text-muted-foreground">{rupee(i.price)} each{i.added_by ? ` · added by ${i.added_by}` : ""}</div>
          </div>
          {editable ? (
            <div className="flex items-center rounded-full border border-border">
              <button className="p-1.5 hover:text-primary" aria-label="Decrease" onClick={() => upd.mutate({ id: i.dish_id, qty: i.quantity - 1 })} data-testid={`button-dec-${i.dish_id}`}>
                {i.quantity === 1 ? <Trash2 className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
              </button>
              <span className="w-6 text-center text-sm tabular-nums">{i.quantity}</span>
              <button className="p-1.5 hover:text-primary" aria-label="Increase" onClick={() => upd.mutate({ id: i.dish_id, qty: i.quantity + 1 })} data-testid={`button-inc-${i.dish_id}`}><Plus className="h-3.5 w-3.5" /></button>
            </div>
          ) : <span className="text-sm tabular-nums">×{i.quantity}</span>}
          <span className="w-16 text-right text-sm font-medium tabular-nums">{rupee(i.line_total)}</span>
        </li>
      ))}
    </ul>
  );
}

export function CartSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { data: cart } = useCart();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reconfirm, setReconfirm] = useState(false);
  const [, nav] = useLocation();
  const { toast } = useToast();
  const doPreview = useMutation({
    mutationFn: () => api<Preview>("POST", "/api/orders/preview"),
    onSuccess: (p) => { setPreview(p); setReconfirm(false); },
    onError: (e: any) => toast({ title: "Can't preview", description: e.message, variant: "destructive" }),
  });
  const place = useMutation({
    mutationFn: () => api<Order>("POST", "/api/orders", { confirmation_id: preview!.confirmation_id, reconfirmed: reconfirm }),
    onSuccess: (o) => {
      queryClient.invalidateQueries({ queryKey: ["/api/cart"] });
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
      setPreview(null);
      onOpenChange(false);
      toast({ title: "Order placed", description: `${o.order_id} · arriving in about ${o.eta_minutes} min` });
      nav(`/orders/${o.order_id}`);
    },
    onError: (e: any) => {
      if (e instanceof ApiError && e.code === "RECONFIRMATION_REQUIRED") { setReconfirm(true); return; }
      if (e instanceof ApiError && ["CART_CHANGED", "CONFIRMATION_EXPIRED"].includes(e.code)) setPreview(null);
      toast({ title: "Order not placed", description: e.message, variant: "destructive" });
    },
  });
  const clear = useMutation({ mutationFn: () => api<Cart>("DELETE", "/api/cart"), onSuccess: (c) => { queryClient.setQueryData(["/api/cart"], c); setPreview(null); } });

  return (
    <Sheet open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) setPreview(null); }}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b border-border p-5">
          <SheetTitle className="font-display text-xl">{preview ? "Review your order" : "Your cart"}</SheetTitle>
          <SheetDescription>{cart?.restaurant ? cart.restaurant.name : "Nothing here yet"}</SheetDescription>
        </SheetHeader>
        <div className="scroll-thin flex-1 overflow-y-auto px-5">
          {!cart?.items.length ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Add dishes from a menu, or ask Genie to build an order for you.</p>
          ) : (
            <>
              <CartLines cart={preview || cart} editable={!preview} />
              {(preview ? [] : cart.warnings).map((w) => (
                <p key={w} className="mb-2 flex gap-2 rounded-md bg-accent p-2.5 text-xs text-accent-foreground"><AlertTriangle className="h-4 w-4 flex-none text-primary" />{w}</p>
              ))}
              {preview && (
                <div className="space-y-2 rounded-lg bg-muted p-4 text-sm">
                  <div className="flex gap-2"><MapPin className="h-4 w-4 flex-none text-primary" /><span>{preview.delivery_address}</span></div>
                  <div className="flex gap-2"><Clock className="h-4 w-4 flex-none text-primary" /><span>Arrives in about {preview.eta_minutes} min</span></div>
                  <div className="flex gap-2"><ShieldCheck className="h-4 w-4 flex-none text-primary" /><span>Checked against your diet and allergens</span></div>
                  <div className="text-xs text-muted-foreground">Confirmation {preview.confirmation_id.slice(0, 12)}… valid for 10 minutes</div>
                </div>
              )}
              {reconfirm && (
                <p className="mt-3 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm">
                  This order is {rupee(preview!.total)}, which is above ₹2,000 or your usual budget of {rupee(cart.budget)}. Tap again to confirm you really want to place it.
                </p>
              )}
            </>
          )}
        </div>
        {!!cart?.items.length && (
          <div className="space-y-3 border-t border-border p-5">
            <div className="flex justify-between text-sm"><span className="text-muted-foreground">Delivery</span><span>Free</span></div>
            <div className="flex justify-between text-base font-semibold"><span>Total</span><span className="tabular-nums" data-testid="text-cart-total">{rupee((preview || cart).total)}</span></div>
            {!preview ? (
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => clear.mutate()} data-testid="button-clear-cart">Clear</Button>
                <Button className="flex-1" onClick={() => doPreview.mutate()} disabled={doPreview.isPending || !cart.restaurant?.is_open} data-testid="button-preview">
                  {doPreview.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Review order
                </Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setPreview(null)}>Edit</Button>
                <Button className="flex-1" onClick={() => place.mutate()} disabled={place.isPending} data-testid="button-place-order">
                  {place.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {reconfirm ? `Yes, place ${rupee(preview.total)} order` : `Place order · ${rupee(preview.total)}`}
                </Button>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
