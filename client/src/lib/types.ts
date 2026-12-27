export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export interface User { id: string; name: string; email: string | null; address: string; city: string; diet: Diet; allergens: string[]; budget: number; phone?: string | null }
export interface Dish { id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number; safe_for_you?: boolean; unsafe_reasons?: string[]; eta_minutes?: number }
export interface Restaurant { id: string; name: string; city: string; cuisine: string; description: string; description_withheld?: boolean; rating: number; is_open: boolean; open_hours: string; price_band: number; distance_km: number; travel_minutes: number; min_price?: number; eta_minutes?: number; veg_count?: number; matching_dishes?: Dish[] }
export interface CartItem { dish_id: string; name: string; price: number; quantity: number; line_total: number; veg_type: string; spice_level: number; allergens: string[]; added_by?: string }
export interface Cart { restaurant: { id: string; name: string; is_open: boolean } | null; items: CartItem[]; item_count: number; subtotal: number; delivery_fee: number; total: number; eta_minutes: number | null; warnings: string[]; over_budget: boolean; budget: number }
export interface Preview extends Cart { confirmation_id: string; expires_at: string; requires_reconfirmation: boolean; reconfirmation_reason?: string | null; delivery_address: string }
export interface Order { order_id: string; status: string; restaurant: { id: string; name?: string }; items: CartItem[]; total: number; eta_minutes: number; eta_remaining_minutes: number; delivery_address: string; placed_at: string; cancelled_at: string | null; can_cancel: boolean; timeline: { status: string; at: string; reached: boolean }[] }
export const CUISINE_IMG: Record<string, string> = {
  "South Indian": "south-indian", Chinese: "chinese", Biryani: "biryani", "Street Food": "street-food",
  Healthy: "healthy", Desserts: "desserts", "North Indian": "north-indian", Seafood: "seafood",
};
export const DIET_LABEL: Record<Diet, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
export const ALLERGEN_LABEL: Record<string, string> = { dairy: "Dairy", gluten: "Gluten", soy: "Soy", peanut: "Peanut", tree_nut: "Tree nuts", egg: "Egg", shellfish: "Shellfish" };
export const rupee = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
