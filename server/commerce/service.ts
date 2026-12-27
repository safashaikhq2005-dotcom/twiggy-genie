/**
 * Twiggy Commerce: restaurants, menus, carts, confirmations, orders, simulator.
 * Every function takes the authenticated user; all reads/writes are scoped to user.id.
 * Shared by the REST API, the MCP server and (through MCP) the Genie agent.
 */
import crypto from "node:crypto";
import { q, q1, tx, vec } from "../lib/db";
import { CONFIG } from "../lib/config";
import { haversineKm, travelMinutes, userPoint, MAX_DELIVERY_KM, CITY_CENTERS } from "./geo";
import { safetyCheck, normalizeAllergens, type Diet } from "./guardrails";
import { embedQuery } from "../agent/rag";

export interface User {
  id: string;
  name: string;
  email: string | null;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval?: boolean;
}

export class CommerceError extends Error {
  constructor(public code: string, message: string, public details: Record<string, any> = {}, public status = 400) {
    super(message);
  }
}

const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

/* ------------------------------------------------------------------ helpers */
function restaurantView(r: any, user: User) {
  const km = haversineKm(userPoint(user), { lat: r.lat, lng: r.lng });
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    // sanitized at seed time; flagged text never reaches the model
    description: r.description,
    description_withheld: !!r.description_flagged,
    rating: Number(r.rating),
    is_open: !!r.is_open,
    open_hours: r.open_hours,
    price_band: r.price_band,
    distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
    deliverable: km <= MAX_DELIVERY_KM,
  };
}

function dishView(d: any, user: User, travel: number) {
  const s = safetyCheck(user, d);
  return {
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: !!d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens || [],
    price: d.price,
    prep_minutes: d.prep_minutes,
    rating: Number(d.rating),
    eta_minutes: d.prep_minutes + travel,
    safe_for_you: s.safe,
    unsafe_reasons: s.reasons,
  };
}

const STOP = new Set(["a", "an", "the", "some", "something", "food", "i", "want", "me", "get", "order", "please", "for", "with", "and", "of", "to", "under", "from", "in", "my", "nice", "good", "dish", "dishes", "item", "items"]);
const tokens = (s: string) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));

const CUISINE_WORDS: Record<string, string> = {
  chinese: "Chinese", noodles: "Chinese", manchurian: "Chinese", biryani: "Biryani", dessert: "Desserts", desserts: "Desserts",
  sweet: "Desserts", sweets: "Desserts", healthy: "Healthy", salad: "Healthy", light: "Healthy", seafood: "Seafood", fish: "Seafood",
  dosa: "South Indian", idli: "South Indian", south: "South Indian", north: "North Indian", punjabi: "North Indian",
  chaat: "Street Food", street: "Street Food", snack: "Street Food", snacks: "Street Food",
};

function keywordScore(qt: string[], d: any, r: any) {
  if (!qt.length) return 0;
  const name = d.name.toLowerCase();
  const rname = r.name.toLowerCase();
  const cuisine = r.cuisine.toLowerCase();
  let s = 0;
  for (const t of qt) {
    if (name.includes(t)) s += 1;
    else if (CUISINE_WORDS[t] && CUISINE_WORDS[t] === r.cuisine) s += 0.7;
    else if (cuisine.includes(t)) s += 0.6;
    else if (rname.split(/\s+/).includes(t)) s += 0.5;
    if (t === "spicy" && d.spice_level >= 4) s += 0.6;
    if ((t === "mild" || t === "light") && d.spice_level <= 2) s += 0.4;
  }
  return s / qt.length;
}

/* ------------------------------------------------------------------ search */
export interface SearchInput {
  query?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  include_closed?: boolean;
  limit?: number;
}

export async function searchRestaurants(user: User, f: SearchInput) {
  const city = user.city;
  const limit = Math.min(Math.max(f.limit ?? 6, 1), 15);
  const extraAllergens = normalizeAllergens(f.exclude_allergens || []);
  const effUser: User = { ...user, allergens: [...new Set([...user.allergens, ...extraAllergens])] };
  const query = (f.query || "").trim();

  let qv: number[] | null = null;
  if (query) qv = await embedQuery(query).catch(() => null);
  const rows = await q(
    `SELECT d.id,d.restaurant_id,d.name,d.veg_type,d.jain_friendly,d.spice_level,d.allergens,d.price,d.prep_minutes,d.rating,
            r.id AS r_id,r.name AS r_name,r.city,r.cuisine,r.description,r.description_flagged,r.lat,r.lng,r.rating AS r_rating,
            r.open_hours,r.is_open,r.price_band
            ${qv ? `, CASE WHEN d.embedding IS NULL THEN NULL ELSE 1 - (d.embedding <=> $2::vector) END AS sim` : ""}
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE r.city = $1`,
    qv ? [city, vec(qv)] : [city],
  );
  const qt = tokens(query);
  const cuisineF = (f.cuisine || "").toLowerCase().trim();
  const byR = new Map<string, { r: any; dishes: any[]; best: number }>();
  let hiddenForSafety = 0;
  let closedMatches = 0;
  const hiddenReasons = new Set<string>();

  for (const row of rows) {
    const r = { id: row.r_id, name: row.r_name, city: row.city, cuisine: row.cuisine, description: row.description, description_flagged: row.description_flagged, lat: row.lat, lng: row.lng, rating: row.r_rating, open_hours: row.open_hours, is_open: row.is_open, price_band: row.price_band };
    if (cuisineF && !r.cuisine.toLowerCase().includes(cuisineF)) continue;
    if (f.min_rating && Number(r.rating) < f.min_rating) continue;
    const kw = keywordScore(qt, row, r);
    const sim = row.sim == null ? null : Number(row.sim);
    let score = query ? (sim != null ? 0.55 * sim + 0.45 * Math.min(kw, 1) : kw) : Number(row.rating) / 5;
    if (query && kw === 0 && (sim == null || sim < 0.6)) continue; // not relevant
    if (f.veg_only && row.veg_type !== "veg") continue;
    if (f.max_price && row.price > f.max_price) continue;
    if (f.min_spice && row.spice_level < f.min_spice) continue;
    if (f.max_spice && row.spice_level > f.max_spice) continue;
    const rv = restaurantView(r, user);
    if (f.max_eta_minutes && row.prep_minutes + rv.travel_minutes > f.max_eta_minutes) continue;
    const s = safetyCheck(effUser, row);
    if (!s.safe) {
      hiddenForSafety++;
      s.reasons.forEach((x) => hiddenReasons.add(x));
      continue;
    }
    if (!r.is_open && !f.include_closed) {
      closedMatches++;
      continue;
    }
    // rating as a light tiebreaker
    score += Number(row.rating) / 100;
    const e = byR.get(r.id) || { r: rv, dishes: [], best: -1 };
    e.dishes.push({ ...dishView(row, effUser, rv.travel_minutes), _score: score });
    e.best = Math.max(e.best, score);
    byR.set(r.id, e);
  }

  const results = [...byR.values()]
    .sort((a, b) => b.best - a.best || b.r.rating - a.r.rating)
    .slice(0, limit)
    .map((e) => {
      const top = e.dishes.sort((a, b) => b._score - a._score).slice(0, 4).map(({ _score, safe_for_you, unsafe_reasons, ...d }) => d);
      return { ...e.r, eta_minutes: Math.min(...top.map((d) => d.eta_minutes)), matching_dishes: top };
    });

  return {
    city,
    applied_filters: { ...f, diet: user.diet, allergens_excluded: effUser.allergens, retrieval: qv ? "hybrid (vector + keyword)" : query ? "keyword" : "rating" },
    results,
    hidden_for_safety: hiddenForSafety,
    hidden_reasons: [...hiddenReasons],
    closed_matches_hidden: closedMatches,
    note: results.length
      ? undefined
      : hiddenForSafety
        ? `No safe matches. ${hiddenForSafety} matching dishes were hidden because they are ${[...hiddenReasons].join("; ")} for this user. Offer a safe alternative.`
        : "No matches. Try relaxing filters.",
  };
}

/* ------------------------------------------------------------------ menu */
export async function getRestaurant(id: string) {
  const r = await q1(`SELECT * FROM restaurants WHERE id = $1`, [String(id || "").toUpperCase()]);
  if (!r) throw new CommerceError("RESTAURANT_NOT_FOUND", `No restaurant with id ${id}`, {}, 404);
  return r;
}

export async function getMenu(user: User, restaurantId: string, includeUnsafe = false) {
  const r = await getRestaurant(restaurantId);
  const rv = restaurantView(r, user);
  const dishes = await q(`SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id`, [r.id]);
  const all = dishes.map((d) => dishView(d, user, rv.travel_minutes));
  const safe = all.filter((d) => d.safe_for_you);
  return {
    restaurant: rv,
    dishes: includeUnsafe ? all : safe,
    hidden_for_safety: all.length - safe.length,
    note: !rv.is_open ? "This restaurant is closed and cannot take orders right now." : undefined,
  };
}

/* ------------------------------------------------------------------ cart */
async function cartRows(userId: string) {
  return q(
    `SELECT c.dish_id, c.quantity, c.added_by, d.name, d.price, d.prep_minutes, d.veg_type, d.jain_friendly, d.allergens, d.spice_level,
            d.restaurant_id, r.name AS restaurant_name, r.is_open, r.lat, r.lng
       FROM cart_items c JOIN dishes d ON d.id = c.dish_id JOIN restaurants r ON r.id = d.restaurant_id
      WHERE c.user_id = $1 ORDER BY c.added_at, c.dish_id`,
    [userId],
  );
}

const cartHash = (rows: any[]) =>
  crypto.createHash("sha256").update(rows.map((r) => `${r.dish_id}x${r.quantity}`).sort().join("|")).digest("hex").slice(0, 32);

export async function viewCart(user: User) {
  const rows = await cartRows(user.id);
  if (!rows.length) return { restaurant: null, items: [], item_count: 0, subtotal: 0, delivery_fee: 0, total: 0, eta_minutes: null, warnings: [] as string[], over_budget: false, budget: user.budget };
  const r0 = rows[0];
  const km = haversineKm(userPoint(user), { lat: r0.lat, lng: r0.lng });
  const items = rows.map((r) => ({ dish_id: r.dish_id, name: r.name, price: r.price, quantity: r.quantity, line_total: r.price * r.quantity, veg_type: r.veg_type, spice_level: r.spice_level, allergens: r.allergens, added_by: r.added_by || undefined }));
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const eta = Math.max(...rows.map((r) => r.prep_minutes)) + travelMinutes(km);
  const warnings: string[] = [];
  if (!r0.is_open) warnings.push("Restaurant is closed; this cart cannot be ordered.");
  for (const r of rows) {
    const s = safetyCheck(user, r);
    if (!s.safe) warnings.push(`${r.name} is ${s.reasons.join(", ")} for your profile.`);
  }
  if (subtotal > user.budget) warnings.push(`Total ₹${subtotal} is above your usual budget of ₹${user.budget}.`);
  if (subtotal > CONFIG.highValueThreshold) warnings.push(`Total is above ₹${CONFIG.highValueThreshold}; you'll be asked to confirm again.`);
  return {
    restaurant: { id: r0.restaurant_id, name: r0.restaurant_name, is_open: !!r0.is_open },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee: 0, // Twiggy One: free delivery, menu prices include taxes
    total: subtotal,
    eta_minutes: eta,
    warnings,
    over_budget: subtotal > user.budget,
    budget: user.budget,
  };
}

export async function addToCart(user: User, dishId: string, quantity = 1, replaceCart = false, addedBy?: string) {
  const qty = Math.floor(Number(quantity) || 1);
  if (qty < 1 || qty > 50) throw new CommerceError("INVALID_QUANTITY", "Quantity must be between 1 and 50.");
  const d = await q1(
    `SELECT d.*, r.is_open, r.name AS restaurant_name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1`,
    [String(dishId || "").toUpperCase()],
  );
  if (!d) throw new CommerceError("DISH_NOT_FOUND", `No dish with id ${dishId}`, {}, 404);
  if (!d.is_open) throw new CommerceError("RESTAURANT_CLOSED", `${d.restaurant_name} is closed and can't take orders right now.`, { restaurant_id: d.restaurant_id });
  const s = safetyCheck(user, d);
  if (!s.safe) {
    const code = s.reasons.some((x) => x.startsWith("contains")) ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT";
    throw new CommerceError(code, `Blocked: ${d.name} is ${s.reasons.join(" and ")} for this user. Suggest a safe alternative instead.`, { dish_id: d.id, reasons: s.reasons });
  }
  const existing = await q(`SELECT DISTINCT d.restaurant_id FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1`, [user.id]);
  if (existing.length && existing[0].restaurant_id !== d.restaurant_id) {
    if (!replaceCart)
      throw new CommerceError("DIFFERENT_RESTAURANT", `Cart has items from another restaurant (${existing[0].restaurant_id}). Ask the user, then call again with replace_cart=true to start a new cart.`, { cart_restaurant_id: existing[0].restaurant_id });
    await q(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);
  }
  await q(
    `INSERT INTO cart_items (user_id, dish_id, quantity, added_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, 50)`,
    [user.id, d.id, qty, addedBy || null],
  );
  return viewCart(user);
}

export async function updateCartItem(user: User, dishId: string, quantity: number) {
  const qty = Math.floor(Number(quantity));
  if (!Number.isFinite(qty) || qty < 0 || qty > 50) throw new CommerceError("INVALID_QUANTITY", "Quantity must be between 0 and 50.");
  const id = String(dishId || "").toUpperCase();
  const row = await q1(`SELECT 1 FROM cart_items WHERE user_id=$1 AND dish_id=$2`, [user.id, id]);
  if (!row) throw new CommerceError("NOT_IN_CART", `${id} is not in the cart.`);
  if (qty === 0) await q(`DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2`, [user.id, id]);
  else await q(`UPDATE cart_items SET quantity=$3 WHERE user_id=$1 AND dish_id=$2`, [user.id, id, qty]);
  return viewCart(user);
}

export async function clearCart(user: User) {
  await q(`DELETE FROM cart_items WHERE user_id=$1`, [user.id]);
  return viewCart(user);
}

/* ------------------------------------------------------------------ preview + place */
export async function previewOrder(user: User) {
  const rows = await cartRows(user.id);
  if (!rows.length) throw new CommerceError("CART_EMPTY", "Cart is empty. Add dishes first.");
  const cart = await viewCart(user);
  if (!cart.restaurant!.is_open) throw new CommerceError("RESTAURANT_CLOSED", `${cart.restaurant!.name} is closed and can't take orders.`);
  for (const r of rows) {
    const s = safetyCheck(user, r);
    if (!s.safe) throw new CommerceError("UNSAFE_ITEM_IN_CART", `${r.name} is ${s.reasons.join(", ")} for this user; remove it first.`, { dish_id: r.dish_id });
  }
  const id = "cnf_" + crypto.randomBytes(12).toString("base64url");
  const requiresReconfirm = cart.total > CONFIG.highValueThreshold || cart.total > user.budget;
  const expires = new Date(Date.now() + CONFIG.confirmationTtlSec * 1000);
  await q(
    `INSERT INTO order_confirmations (id,user_id,restaurant_id,cart_hash,items,total,eta_minutes,requires_reconfirmation,expires_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
    [id, user.id, cart.restaurant!.id, cartHash(rows), JSON.stringify(cart.items), cart.total, cart.eta_minutes, requiresReconfirm, expires.toISOString()],
  );
  const reasons: string[] = [];
  if (cart.total > CONFIG.highValueThreshold) reasons.push(`total ₹${cart.total} is above ₹${CONFIG.highValueThreshold}`);
  if (cart.total > user.budget) reasons.push(`total ₹${cart.total} is above the user's budget of ₹${user.budget}`);
  return {
    confirmation_id: id,
    expires_at: expires.toISOString(),
    restaurant: cart.restaurant,
    items: cart.items,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    delivery_address: user.address || CITY_CENTERS[user.city]?.area || user.city,
    requires_reconfirmation: requiresReconfirm,
    reconfirmation_reasons: reasons,
    instructions: requiresReconfirm
      ? "Show this preview, ask the user to confirm. Because of the reasons above, after their first yes ask once more explicitly with the total, then call place_order with reconfirmed=true."
      : "Show this preview to the user and wait for an explicit yes before calling place_order with this confirmation_id.",
  };
}

function buildSchedule(prepMax: number, eta: number) {
  const k = 60 / CONFIG.simSpeed; // real seconds per simulated minute
  const accepted = 20;
  const preparing = 45;
  const ofd = Math.max(preparing + 30, preparing + Math.round(prepMax * k));
  const delivered = Math.max(ofd + 30, Math.round(eta * k));
  return { PLACED: 0, ACCEPTED: accepted, PREPARING: preparing, OUT_FOR_DELIVERY: ofd, DELIVERED: delivered };
}

export async function placeOrder(user: User, confirmationId: string, reconfirmed = false) {
  const c = await q1(`SELECT *, (expires_at < now()) AS expired FROM order_confirmations WHERE id = $1 AND user_id = $2`, [String(confirmationId || ""), user.id]);
  if (!c) throw new CommerceError("CONFIRMATION_INVALID", "Unknown confirmation_id. Call preview_order, show it to the user and get a yes first.");
  if (c.used_at) throw new CommerceError("CONFIRMATION_USED", `This confirmation was already used for order ${c.order_id}.`, { order_id: c.order_id });
  if (c.expired) throw new CommerceError("CONFIRMATION_EXPIRED", "Confirmation expired. Call preview_order again and re-confirm with the user.");
  const rows = await cartRows(user.id);
  if (cartHash(rows) !== c.cart_hash) throw new CommerceError("CART_CHANGED", "Cart changed after the preview. Call preview_order again and re-confirm.");
  const r = await getRestaurant(c.restaurant_id);
  if (!r.is_open) throw new CommerceError("RESTAURANT_CLOSED", `${r.name} is closed and can't take orders.`);
  for (const row of rows) {
    const s = safetyCheck(user, row);
    if (!s.safe) throw new CommerceError("UNSAFE_ITEM_IN_CART", `${row.name} is ${s.reasons.join(", ")}.`);
  }
  if (c.requires_reconfirmation && !reconfirmed)
    throw new CommerceError("RECONFIRMATION_REQUIRED", `Total ₹${c.total} needs a second explicit confirmation from the user (above ₹${CONFIG.highValueThreshold} or above budget ₹${user.budget}). Ask again, then call place_order with reconfirmed=true.`, { total: c.total });

  const orderId = "TWG-" + crypto.randomBytes(5).toString("hex").toUpperCase();
  const prepMax = Math.max(...rows.map((x) => x.prep_minutes));
  const schedule = buildSchedule(prepMax, c.eta_minutes);
  const address = user.address || CITY_CENTERS[user.city]?.area || user.city;
  // One atomic statement: claim the confirmation (single use), create the order, clear the cart.
  const res = await tx([
    [
      `WITH claimed AS (
         UPDATE order_confirmations SET used_at = now(), order_id = $2
          WHERE id = $1 AND user_id = $3 AND used_at IS NULL AND expires_at > now()
          RETURNING id, restaurant_id, items, total, eta_minutes
       ), ins AS (
         INSERT INTO orders (id,user_id,restaurant_id,confirmation_id,items,total,eta_minutes,delivery_address,schedule)
         SELECT $2, $3, restaurant_id, id, items, total, eta_minutes, $4, $5::jsonb FROM claimed
         RETURNING id
       ), del AS (
         DELETE FROM cart_items WHERE user_id = $3 AND EXISTS (SELECT 1 FROM ins)
       )
       SELECT id FROM ins`,
      [c.id, orderId, user.id, address, JSON.stringify(schedule)],
    ],
  ]);
  if (!res[0]?.length) throw new CommerceError("CONFIRMATION_USED", "Confirmation could not be claimed (already used or expired).");
  return trackOrder(user, orderId);
}

/* ------------------------------------------------------------------ tracking */
export function statusAt(o: any, now = Date.now()) {
  const placed = new Date(o.placed_at).getTime();
  const sched = typeof o.schedule === "string" ? JSON.parse(o.schedule) : o.schedule;
  const elapsed = (now - placed) / 1000;
  const timeline = STATUSES.map((s) => ({ status: s, at: new Date(placed + sched[s] * 1000).toISOString(), reached: !o.cancelled_at && elapsed >= sched[s] }));
  if (o.cancelled_at) return { status: "CANCELLED" as OrderStatus, timeline, eta_remaining_minutes: 0 };
  let status: OrderStatus = "PLACED";
  for (const s of STATUSES) if (elapsed >= sched[s]) status = s;
  const remainingSec = Math.max(0, sched.DELIVERED - elapsed);
  return { status, timeline, eta_remaining_minutes: Math.ceil((remainingSec / 60) * CONFIG.simSpeed) };
}

function orderView(o: any, r?: any) {
  const st = statusAt(o);
  return {
    order_id: o.id,
    status: st.status,
    restaurant: r ? { id: r.id, name: r.name } : { id: o.restaurant_id },
    items: o.items,
    total: o.total,
    eta_minutes: o.eta_minutes,
    eta_remaining_minutes: st.eta_remaining_minutes,
    delivery_address: o.delivery_address,
    placed_at: new Date(o.placed_at).toISOString(),
    cancelled_at: o.cancelled_at ? new Date(o.cancelled_at).toISOString() : null,
    can_cancel: st.status === "PLACED" || st.status === "ACCEPTED",
    timeline: st.timeline,
  };
}

export async function trackOrder(user: User, orderId?: string) {
  const o = orderId
    ? await q1(`SELECT o.*, r.name AS r_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.id = $1 AND o.user_id = $2`, [String(orderId).toUpperCase(), user.id])
    : await q1(`SELECT o.*, r.name AS r_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.user_id = $1 ORDER BY placed_at DESC LIMIT 1`, [user.id]);
  if (!o) throw new CommerceError("ORDER_NOT_FOUND", orderId ? `No order ${orderId} for this user.` : "This user has no orders yet.", {}, 404);
  return orderView(o, { id: o.restaurant_id, name: o.r_name });
}

export async function listOrders(user: User, limit = 20) {
  const rows = await q(`SELECT o.*, r.name AS r_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.user_id=$1 ORDER BY placed_at DESC LIMIT $2`, [user.id, limit]);
  return rows.map((o) => orderView(o, { id: o.restaurant_id, name: o.r_name }));
}

export async function cancelOrder(user: User, orderId: string, reason?: string) {
  const cur = await trackOrder(user, orderId);
  if (cur.status === "CANCELLED") throw new CommerceError("ALREADY_CANCELLED", `Order ${cur.order_id} is already cancelled.`);
  if (!cur.can_cancel) throw new CommerceError("CANNOT_CANCEL", `Order ${cur.order_id} is ${cur.status}; it can only be cancelled before the restaurant starts preparing.`, { status: cur.status });
  await q(`UPDATE orders SET cancelled_at = now(), cancel_reason = $3 WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL`, [cur.order_id, user.id, reason || null]);
  return trackOrder(user, cur.order_id);
}

/* ------------------------------------------------------------------ preference memory (G2) */
export async function usualOrder(user: User, restaurantQuery?: string) {
  const rows = await q(
    `SELECT o.restaurant_id, r.name AS restaurant_name, item->>'dish_id' AS dish_id, item->>'name' AS name,
            (item->>'quantity')::int AS quantity, (item->>'price')::int AS price, o.placed_at
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id, jsonb_array_elements(o.items) item
      WHERE o.user_id = $1 AND o.cancelled_at IS NULL`,
    [user.id],
  );
  const rq = (restaurantQuery || "").toLowerCase().trim();
  const filtered = rq ? rows.filter((r) => r.restaurant_name.toLowerCase().includes(rq) || r.restaurant_id.toLowerCase() === rq) : rows;
  const counts = new Map<string, any>();
  for (const r of filtered) {
    const k = r.dish_id;
    const e = counts.get(k) || { ...r, times_ordered: 0, total_qty: 0 };
    e.times_ordered++;
    e.total_qty += r.quantity;
    counts.set(k, e);
  }
  const usual = [...counts.values()].sort((a, b) => b.times_ordered - a.times_ordered).slice(0, 5)
    .map(({ placed_at, quantity, ...x }) => ({ ...x, typical_quantity: Math.max(1, Math.round(x.total_qty / x.times_ordered)) }));
  return { past_orders_considered: new Set(filtered.map((r) => r.placed_at)).size, usual };
}

/* ------------------------------------------------------------------ suggestions (bonus: time of day + weather) */
const weatherCache = new Map<string, { at: number; data: any }>();
async function weatherFor(city: string) {
  const c = CITY_CENTERS[city];
  const hit = weatherCache.get(city);
  if (hit && Date.now() - hit.at < 20 * 60 * 1000) return hit.data;
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lng}&current=temperature_2m,precipitation,weather_code`, { signal: AbortSignal.timeout(4000) });
    const j: any = await r.json();
    const data = { temperature_c: j.current?.temperature_2m, raining: (j.current?.precipitation ?? 0) > 0.1, code: j.current?.weather_code };
    weatherCache.set(city, { at: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

export async function suggestions(user: User) {
  const hour = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date())) % 24;
  const slot = hour < 11 ? "breakfast" : hour < 16 ? "lunch" : hour < 19 ? "evening snacks" : hour < 23 ? "dinner" : "late-night";
  const w = await weatherFor(user.city);
  const ideas: Record<string, string> = {
    breakfast: "idli dosa upma",
    lunch: "thali biryani rice",
    "evening snacks": "chaat vada pav pav bhaji",
    dinner: "biryani paneer curry",
    "late-night": "dessert noodles roll",
  };
  let query = ideas[slot];
  let reason = `It's ${slot} time in ${user.city}.`;
  if (w?.raining) { query = "pakora chaat vada pav"; reason += " It's raining, so something hot and crispy."; }
  else if (w?.temperature_c != null && w.temperature_c >= 32) { query = "salad lemon rice dessert"; reason += ` It's ${Math.round(w.temperature_c)}°C, so something light.`; }
  else if (w?.temperature_c != null && w.temperature_c <= 18) { query = "biryani dal makhani soup"; reason += ` It's a cool ${Math.round(w.temperature_c)}°C, so something warm.`; }
  const s = await searchRestaurants(user, { query, limit: 4 });
  return { slot, weather: w, reason, picks: s.results };
}

export async function listRestaurants(user: User, f: { cuisine?: string; veg_only?: boolean; min_rating?: number; max_eta?: number } = {}) {
  const rows = await q(
    `SELECT r.*, (SELECT min(price) FROM dishes d WHERE d.restaurant_id=r.id) AS min_price,
            (SELECT round(avg(prep_minutes))::int FROM dishes d WHERE d.restaurant_id=r.id) AS avg_prep,
            (SELECT count(*)::int FROM dishes d WHERE d.restaurant_id=r.id AND d.veg_type='veg') AS veg_count
       FROM restaurants r WHERE r.city=$1 ORDER BY r.is_open DESC, r.rating DESC`,
    [user.city],
  );
  return rows
    .map((r) => {
      const v = restaurantView(r, user);
      return { ...v, min_price: r.min_price, eta_minutes: r.avg_prep + v.travel_minutes, veg_count: r.veg_count };
    })
    .filter((r) => (!f.cuisine || r.cuisine === f.cuisine) && (!f.min_rating || r.rating >= f.min_rating) && (!f.max_eta || r.eta_minutes <= f.max_eta) && (!f.veg_only || r.veg_count > 0));
}
