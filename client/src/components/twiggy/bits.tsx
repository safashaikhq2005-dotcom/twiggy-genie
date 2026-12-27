import { Flame, Star } from "lucide-react";
import type { Dish } from "@/lib/types";
import { ALLERGEN_LABEL } from "@/lib/types";

export function VegMark({ type }: { type: string }) {
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return <span className={`veg-mark ${type === "veg" ? "" : type}`} role="img" aria-label={label} title={label} />;
}
export function Spice({ level }: { level: number }) {
  if (!level) return <span className="text-xs text-muted-foreground">Mild</span>;
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`Spice ${level} of 5`} title={`Spice ${level}/5`}>
      {Array.from({ length: 5 }).map((_, i) => <Flame key={i} className={`h-3 w-3 ${i < level ? "text-primary" : "text-border"}`} />)}
    </span>
  );
}
export function Rating({ value }: { value: number }) {
  return <span className="inline-flex items-center gap-1 text-xs font-medium tabular-nums"><Star className="h-3 w-3 fill-[hsl(var(--saffron))] text-[hsl(var(--saffron))]" />{value.toFixed(1)}</span>;
}
export function AllergenTags({ list, highlight = [] }: { list: string[]; highlight?: string[] }) {
  if (!list?.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {list.map((a) => (
        <span key={a} className={`rounded-full px-2 py-0.5 text-[12px] leading-4 ${highlight.includes(a) ? "bg-destructive/10 text-destructive font-medium" : "bg-muted text-muted-foreground"}`}>{ALLERGEN_LABEL[a] || a}</span>
      ))}
    </span>
  );
}
export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2" aria-label="Twiggy">
      <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden>
        <circle cx="16" cy="16" r="15" fill="hsl(var(--primary))" />
        <path d="M10 21c3-7 6-10 12-11M15 12c-1-3 0-5 2-6M18 15c2 0 4 1 5 3" stroke="hsl(40 60% 96%)" strokeWidth="2" strokeLinecap="round" fill="none" />
      </svg>
      <span className={`font-display text-xl font-bold tracking-tight ${light ? "text-[hsl(40_40%_96%)]" : ""}`}>Twiggy</span>
    </span>
  );
}
export const dishMeta = (d: Dish) => `${d.prep_minutes} min prep`;
