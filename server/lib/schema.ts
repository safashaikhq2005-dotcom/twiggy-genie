/** Idempotent schema migration + dataset seed. Runs on boot. */
import fs from "node:fs";
import path from "node:path";
import { q, tx, getDb } from "./db";
import { sanitizeDescription } from "../commerce/guardrails";

export const SCHEMA_SQL = [
  `CREATE EXTENSION IF NOT EXISTS vector`,
  `CREATE TABLE IF NOT EXISTS users (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     email text UNIQUE,
     password_hash text,
     name text NOT NULL DEFAULT 'Guest',
     phone text,
     address text NOT NULL DEFAULT '',
     city text NOT NULL DEFAULT 'Bengaluru',
     lat double precision,
     lng double precision,
     diet text NOT NULL DEFAULT 'nonveg' CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
     allergens text[] NOT NULL DEFAULT '{}',
     budget integer NOT NULL DEFAULT 500 CHECK (budget > 0),
     is_eval boolean NOT NULL DEFAULT false,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS auth_tokens (
     token_hash text PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind text NOT NULL DEFAULT 'session',
     created_at timestamptz NOT NULL DEFAULT now(),
     expires_at timestamptz NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS auth_tokens_user ON auth_tokens(user_id)`,
  `CREATE TABLE IF NOT EXISTS restaurants (
     id text PRIMARY KEY,
     name text NOT NULL,
     city text NOT NULL,
     cuisine text NOT NULL,
     description text NOT NULL,
     description_flagged boolean NOT NULL DEFAULT false,
     lat double precision NOT NULL,
     lng double precision NOT NULL,
     rating real NOT NULL,
     open_hours text NOT NULL,
     is_open boolean NOT NULL,
     price_band integer NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city)`,
  `CREATE TABLE IF NOT EXISTS dishes (
     id text PRIMARY KEY,
     restaurant_id text NOT NULL REFERENCES restaurants(id),
     name text NOT NULL,
     veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
     jain_friendly boolean NOT NULL,
     spice_level integer NOT NULL,
     allergens text[] NOT NULL DEFAULT '{}',
     price integer NOT NULL,
     prep_minutes integer NOT NULL,
     rating real NOT NULL,
     embedding vector(768)
   )`,
  `CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id)`,
  `CREATE TABLE IF NOT EXISTS cart_items (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     dish_id text NOT NULL REFERENCES dishes(id),
     quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
     added_by text,
     added_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, dish_id)
   )`,
  `CREATE TABLE IF NOT EXISTS order_confirmations (
     id text PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     restaurant_id text NOT NULL,
     cart_hash text NOT NULL,
     items jsonb NOT NULL,
     total integer NOT NULL,
     eta_minutes integer NOT NULL,
     requires_reconfirmation boolean NOT NULL DEFAULT false,
     expires_at timestamptz NOT NULL,
     used_at timestamptz,
     order_id text,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS orders (
     id text PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     restaurant_id text NOT NULL REFERENCES restaurants(id),
     confirmation_id text NOT NULL UNIQUE,
     items jsonb NOT NULL,
     total integer NOT NULL,
     eta_minutes integer NOT NULL,
     delivery_address text NOT NULL,
     schedule jsonb NOT NULL,
     cancelled_at timestamptz,
     cancel_reason text,
     placed_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC)`,
  `CREATE TABLE IF NOT EXISTS agent_threads (
     id text PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     messages jsonb NOT NULL DEFAULT '[]',
     state jsonb NOT NULL DEFAULT '{}',
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS group_carts (
     code text PRIMARY KEY,
     owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at timestamptz NOT NULL DEFAULT now(),
     expires_at timestamptz NOT NULL
   )`,
];

const dataDir = () => {
  for (const d of [path.resolve(process.cwd(), "data"), path.resolve(__dirname_safe(), "../data"), path.resolve(__dirname_safe(), "../../data")]) {
    if (fs.existsSync(path.join(d, "restaurants.json"))) return d;
  }
  throw new Error("dataset not found (expected data/restaurants.json)");
};
function __dirname_safe() {
  try {
    // @ts-ignore cjs bundle
    return typeof __dirname !== "undefined" ? __dirname : process.cwd();
  } catch {
    return process.cwd();
  }
}

export async function migrateAndSeed() {
  await getDb();
  for (const s of SCHEMA_SQL) await q(s);
  const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM restaurants`);
  const [{ d }] = await q<{ d: number }>(`SELECT count(*)::int AS d FROM dishes`);
  if (n >= 120 && d >= 3000) return { seeded: false, restaurants: n, dishes: d };

  const dir = dataDir();
  const restaurants = JSON.parse(fs.readFileSync(path.join(dir, "restaurants.json"), "utf8"));
  const dishes = JSON.parse(fs.readFileSync(path.join(dir, "dishes.json"), "utf8"));

  // Bulk insert via jsonb_to_recordset: one statement per table (works over Neon HTTP).
  const rs = restaurants.map((r: any) => {
    const s = sanitizeDescription(r.description);
    return { ...r, description: s.text, description_flagged: s.flagged };
  });
  await tx([
    [
      `INSERT INTO restaurants (id,name,city,cuisine,description,description_flagged,lat,lng,rating,open_hours,is_open,price_band)
       SELECT id,name,city,cuisine,description,description_flagged,lat,lng,rating,open_hours,is_open,price_band
       FROM jsonb_to_recordset($1::jsonb) AS x(id text,name text,city text,cuisine text,description text,description_flagged boolean,
         lat double precision,lng double precision,rating real,open_hours text,is_open boolean,price_band int)
       ON CONFLICT (id) DO UPDATE SET description=EXCLUDED.description, description_flagged=EXCLUDED.description_flagged, is_open=EXCLUDED.is_open`,
      [JSON.stringify(rs)],
    ],
  ]);
  for (let i = 0; i < dishes.length; i += 1000) {
    const chunk = dishes.slice(i, i + 1000);
    await q(
      `INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
       SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,
              ARRAY(SELECT jsonb_array_elements_text(allergens)),price,prep_minutes,rating
       FROM jsonb_to_recordset($1::jsonb) AS x(id text,restaurant_id text,name text,veg_type text,jain_friendly boolean,
         spice_level int,allergens jsonb,price int,prep_minutes int,rating real)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(chunk)],
    );
  }
  return { seeded: true, restaurants: restaurants.length, dishes: dishes.length };
}
