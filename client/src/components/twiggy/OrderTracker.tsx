import { useEffect, useState } from "react";
import { Check, ChefHat, Bike, Home, ClipboardCheck, XCircle } from "lucide-react";
import { API_BASE, getToken, queryClient } from "@/lib/queryClient";
import type { Order } from "@/lib/types";

const STEPS = [
  { s: "PLACED", label: "Placed", icon: ClipboardCheck },
  { s: "ACCEPTED", label: "Accepted", icon: Check },
  { s: "PREPARING", label: "Preparing", icon: ChefHat },
  { s: "OUT_FOR_DELIVERY", label: "On the way", icon: Bike },
  { s: "DELIVERED", label: "Delivered", icon: Home },
];

/** G3: live order status over SSE. */
export function useOrderStream(orderId: string | undefined, initial?: Order) {
  const [order, setOrder] = useState<Order | undefined>(initial);
  useEffect(() => {
    if (!orderId) return;
    const t = getToken();
    const es = new EventSource(`${API_BASE}/api/orders/${orderId}/stream?token=${encodeURIComponent(t || "")}`);
    es.addEventListener("status", (e: MessageEvent) => {
      const o = JSON.parse(e.data);
      setOrder(o);
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
    });
    es.addEventListener("end", () => es.close());
    es.onerror = () => { /* browser retries automatically */ };
    return () => es.close();
  }, [orderId]);
  return order;
}

export function OrderStepper({ order, compact = false }: { order: Order; compact?: boolean }) {
  if (order.status === "CANCELLED")
    return <div className="flex items-center gap-2 text-sm text-destructive"><XCircle className="h-4 w-4" /> Cancelled</div>;
  const idx = STEPS.findIndex((x) => x.s === order.status);
  return (
    <ol className={`flex items-start ${compact ? "gap-1" : "gap-2"}`} aria-label="Order progress">
      {STEPS.map((st, i) => {
        const done = i <= idx;
        const Icon = st.icon;
        return (
          <li key={st.s} className="flex flex-1 flex-col items-center text-center">
            <div className="flex w-full items-center">
              <div className={`h-0.5 flex-1 ${i === 0 ? "opacity-0" : done ? "bg-primary" : "bg-border"}`} />
              <span className={`flex ${compact ? "h-7 w-7" : "h-9 w-9"} items-center justify-center rounded-full border-2 transition-colors ${done ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground"} ${i === idx && order.status !== "DELIVERED" ? "ring-4 ring-primary/20" : ""}`}>
                <Icon className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
              </span>
              <div className={`h-0.5 flex-1 ${i === STEPS.length - 1 ? "opacity-0" : i < idx ? "bg-primary" : "bg-border"}`} />
            </div>
            <span className={`mt-1.5 text-[12px] leading-4 ${done ? "font-medium text-foreground" : "text-muted-foreground"}`}>{st.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
