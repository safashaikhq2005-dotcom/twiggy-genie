import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ShoppingBag, Sparkles, X, MapPin, LogOut, User as UserIcon, Receipt, UtensilsCrossed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useAuth } from "@/lib/auth";
import { Logo } from "./bits";
import { CartSheet, useCart } from "./CartSheet";
import { Genie } from "./Genie";
import { rupee } from "@/lib/types";

export function Shell({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const { data: cart } = useCart();
  const [cartOpen, setCartOpen] = useState(false);
  const [genieOpen, setGenieOpen] = useState(true);
  const [mobileGenie, setMobileGenie] = useState(false);
  const [loc] = useLocation();
  const nav = [
    { href: "/", label: "Menu", icon: UtensilsCrossed },
    { href: "/orders", label: "Orders", icon: Receipt },
    { href: "/profile", label: "Profile", icon: UserIcon },
  ];
  return (
    <div className="flex min-h-screen flex-col">
      <header className="ink sticky top-0 z-40 border-b border-white/10">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-4 px-4 md:px-6">
          <Link href="/" data-testid="link-home"><Logo light /></Link>
          <span className="hidden items-center gap-1 rounded-full border border-white/15 px-3 py-1 text-xs text-white/75 md:inline-flex"><MapPin className="h-3 w-3" />{user?.city}</span>
          <nav className="ml-2 hidden gap-1 md:flex">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className={`rounded-full px-3 py-1.5 text-sm transition-colors ${loc === n.href ? "bg-white/10 text-white" : "text-white/70 hover:text-white"}`} data-testid={`link-${n.label.toLowerCase()}`}>{n.label}</Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" className="hidden text-white hover:bg-white/10 hover:text-white lg:inline-flex" onClick={() => setGenieOpen(!genieOpen)} data-testid="button-toggle-genie">
              <Sparkles className="mr-2 h-4 w-4 text-[hsl(var(--saffron))]" />{genieOpen ? "Hide Genie" : "Ask Genie"}
            </Button>
            <Button onClick={() => setCartOpen(true)} className="rounded-full" data-testid="button-open-cart">
              <ShoppingBag className="mr-2 h-4 w-4" />
              {cart?.item_count ? <>{cart.item_count} · {rupee(cart.total)}</> : "Cart"}
            </Button>
            <Button size="icon" variant="ghost" className="text-white/70 hover:bg-white/10 hover:text-white" onClick={signOut} aria-label="Sign out" data-testid="button-logout"><LogOut className="h-4 w-4" /></Button>
          </div>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-[1440px] flex-1">
        <main className="min-w-0 flex-1 pb-24 md:pb-10">{children}</main>
        {genieOpen && (
          <aside className="sticky top-16 hidden h-[calc(100vh-4rem)] w-[400px] flex-none border-l border-border lg:block" aria-label="Genie assistant">
            <Genie />
          </aside>
        )}
      </div>
      {/* mobile bottom nav + Genie */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-card md:hidden">
        {nav.map((n) => (
          <Link key={n.href} href={n.href} className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[12px] ${loc === n.href ? "text-primary" : "text-muted-foreground"}`}><n.icon className="h-5 w-5" />{n.label}</Link>
        ))}
      </nav>
      <Button onClick={() => setMobileGenie(true)} className="fixed bottom-20 right-4 z-40 h-12 rounded-full px-5 shadow-lg lg:hidden" data-testid="button-mobile-genie">
        <Sparkles className="mr-2 h-4 w-4" /> Genie
      </Button>
      <Sheet open={mobileGenie} onOpenChange={setMobileGenie}>
        <SheetContent side="bottom" className="h-[88vh] p-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Genie</SheetTitle>
          <button onClick={() => setMobileGenie(false)} className="absolute right-3 top-3 z-10 rounded-full p-1.5 hover:bg-muted" aria-label="Close"><X className="h-4 w-4" /></button>
          <Genie compact />
        </SheetContent>
      </Sheet>
      <CartSheet open={cartOpen} onOpenChange={setCartOpen} />
    </div>
  );
}
