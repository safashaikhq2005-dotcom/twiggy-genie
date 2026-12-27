/**
 * Auth: email/password (scrypt), opaque bearer tokens (only SHA-256 hashes are stored).
 * The same bearer token authenticates the REST API, the Genie chat and the MCP endpoint.
 */
import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { q, q1 } from "./db";
import { CONFIG } from "./config";
import { normalizeAllergens, normalizeDiet } from "../commerce/guardrails";
import { normalizeCity, CITY_CENTERS } from "../commerce/geo";
import type { User } from "../commerce/service";

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}
export function verifyPassword(pw: string, stored: string | null) {
  if (!stored) return false;
  const [, saltHex, keyHex] = stored.split("$");
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64);
  const exp = Buffer.from(keyHex, "hex");
  return exp.length === key.length && crypto.timingSafeEqual(exp, key);
}

export async function issueToken(userId: string, kind = "session") {
  const token = "twg_" + crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + CONFIG.sessionTtlDays * 864e5);
  await q(`INSERT INTO auth_tokens (token_hash,user_id,kind,expires_at) VALUES ($1,$2,$3,$4)`, [sha(token), userId, kind, expires.toISOString()]);
  return token;
}

export async function revokeToken(token: string) {
  await q(`DELETE FROM auth_tokens WHERE token_hash=$1`, [sha(token)]);
}

const USER_COLS = `u.id,u.name,u.email,u.address,u.city,u.lat,u.lng,u.diet,u.allergens,u.budget,u.is_eval,u.phone`;

export async function userFromToken(token: string | undefined | null): Promise<User | null> {
  if (!token || !token.startsWith("twg_")) return null;
  const u = await q1<User>(
    `SELECT ${USER_COLS} FROM auth_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.expires_at > now()`,
    [sha(token)],
  );
  return u ? { ...u, allergens: u.allergens || [] } : null;
}

export function bearer(req: Request): string | null {
  const h = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m) return m[1].trim();
  // EventSource can't set headers: allow ?token= for SSE endpoints only
  if (req.path.endsWith("/stream") && typeof req.query.token === "string") return req.query.token;
  return null;
}

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const u = await userFromToken(bearer(req)).catch(() => null);
  if (!u) return res.status(401).json({ error: "UNAUTHORIZED", message: "Missing or invalid bearer token." });
  (req as any).user = u;
  next();
}

export interface ProfileInput {
  name?: string;
  email?: string;
  password?: string;
  phone?: string;
  address?: string;
  city?: string;
  lat?: number | null;
  lng?: number | null;
  diet?: string;
  allergens?: string[] | string;
  budget?: number;
}

export function cleanProfile(p: ProfileInput) {
  const city = normalizeCity(p.city);
  const budget = Math.round(Number(p.budget));
  return {
    name: (p.name || "").toString().trim().slice(0, 80) || "Twiggy member",
    phone: p.phone ? String(p.phone).slice(0, 20) : null,
    address: (p.address || "").toString().trim().slice(0, 200) || CITY_CENTERS[city].area,
    city,
    lat: p.lat != null && Number.isFinite(Number(p.lat)) ? Number(p.lat) : null,
    lng: p.lng != null && Number.isFinite(Number(p.lng)) ? Number(p.lng) : null,
    diet: normalizeDiet(p.diet),
    allergens: normalizeAllergens(p.allergens || []),
    budget: Number.isFinite(budget) && budget > 0 ? Math.min(budget, 100000) : 500,
  };
}

export async function createUser(p: ProfileInput, opts: { isEval?: boolean } = {}) {
  const c = cleanProfile(p);
  const email = p.email ? String(p.email).trim().toLowerCase() : null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Invalid email"), { status: 400 });
  if (!opts.isEval && (!p.password || String(p.password).length < 8)) throw Object.assign(new Error("Password must be at least 8 characters"), { status: 400 });
  if (email && (await q1(`SELECT 1 FROM users WHERE email=$1`, [email]))) throw Object.assign(new Error("An account with this email already exists"), { status: 409 });
  const row = await q1<{ id: string }>(
    `INSERT INTO users (email,password_hash,name,phone,address,city,lat,lng,diet,allergens,budget,is_eval)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [email, p.password ? hashPassword(String(p.password)) : null, c.name, c.phone, c.address, c.city, c.lat, c.lng, c.diet, c.allergens, c.budget, !!opts.isEval],
  );
  return row!.id;
}

export async function updateProfile(userId: string, p: ProfileInput) {
  const cur = await q1<any>(`SELECT * FROM users WHERE id=$1`, [userId]);
  const merged = cleanProfile({ ...cur, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) });
  // if city changed and no explicit coordinates, reset to city centre
  if (p.city && merged.city !== cur.city && p.lat === undefined) { merged.lat = null; merged.lng = null; }
  await q(
    `UPDATE users SET name=$2,phone=$3,address=$4,city=$5,lat=$6,lng=$7,diet=$8,allergens=$9,budget=$10 WHERE id=$1`,
    [userId, merged.name, merged.phone, merged.address, merged.city, merged.lat, merged.lng, merged.diet, merged.allergens, merged.budget],
  );
}

export async function login(email: string, password: string) {
  const u = await q1<any>(`SELECT id,password_hash FROM users WHERE email=$1`, [String(email || "").trim().toLowerCase()]);
  if (!u || !verifyPassword(String(password || ""), u.password_hash)) return null;
  return issueToken(u.id);
}
