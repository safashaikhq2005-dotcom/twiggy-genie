import type { Express, Request, Response, NextFunction } from "express";
import express from "express";
import crypto from "node:crypto";
import type { Server } from "http";
import * as svc from "./commerce/service";
import { CommerceError } from "./commerce/service";
import { safetyCheck } from "./commerce/guardrails";
import { CITIES } from "./commerce/geo";
import { requireUser, createUser, issueToken, login, revokeToken, bearer, updateProfile, userFromToken } from "./lib/auth";
import { mountMcp } from "./mcp";
import { runGenie, resetThread, type GenieEvent } from "./agent/genie";
import { availableProviders } from "./agent/llm";
import { embedStatus } from "./agent/rag";
import { transcribeAny, synthesize, ttsAvailability, VOICES } from "./voice/voice";
import { getDb, q, q1 } from "./lib/db";
import { CONFIG } from "./lib/config";

type H = (req: Request, res: Response) => Promise<any>;
const wrap = (fn: H) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch((e: any) => {
    if (e instanceof CommerceError) return res.status(e.status).json({ error: e.code, message: e.message, ...e.details });
    if (e?.status) return res.status(e.status).json({ error: "REQUEST_FAILED", message: e.message });
    next(e);
  });
const U = (req: Request) => (req as any).user as svc.User;

function sse(res: Response) {
  res.status(200).set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders?.();
  return (event: string, data: any) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  /* ------------------------------------------------ health / meta */
  app.get("/api/health", wrap(async (_req, res) => {
    const db = await getDb();
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM dishes`);
    res.json({ ok: true, db: db.kind, dishes: n, embeddings: embedStatus, llm: availableProviders(), voice: ttsAvailability(), sim_speed: CONFIG.simSpeed });
  }));
  app.get("/api/meta", (_req, res) => res.json({ cities: CITIES, diets: ["veg", "jain", "eggetarian", "nonveg"], allergens: ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"], voices: VOICES, voice: ttsAvailability(), high_value_threshold: CONFIG.highValueThreshold }));

  /* ------------------------------------------------ auth (M1) */
  app.post("/api/auth/signup", wrap(async (req, res) => {
    const id = await createUser(req.body || {});
    const token = await issueToken(id);
    res.status(201).json({ token, user: await userFromToken(token) });
  }));
  app.post("/api/auth/login", wrap(async (req, res) => {
    const token = await login(req.body?.email, req.body?.password);
    if (!token) return res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Email or password is incorrect." });
    res.json({ token, user: await userFromToken(token) });
  }));
  app.post("/api/auth/logout", wrap(async (req, res) => {
    const t = bearer(req);
    if (t) await revokeToken(t);
    res.json({ ok: true });
  }));
  app.get("/api/me", requireUser, (req, res) => res.json(U(req)));
  app.put("/api/me", requireUser, wrap(async (req, res) => {
    const { password, email, ...rest } = req.body || {};
    await updateProfile(U(req).id, rest);
    await q(`DELETE FROM agent_threads WHERE user_id=$1`, [U(req).id]); // profile is in the system prompt
    const t = bearer(req)!;
    res.json(await userFromToken(t));
  }));
  /** Long-lived token for MCP clients (Claude Desktop / Cursor). */
  app.post("/api/me/mcp-token", requireUser, wrap(async (req, res) => res.json({ token: await issueToken(U(req).id, "mcp") })));

  /** REQUIRED CONTRACT: fresh user from a profile; token works as MCP bearer. */
  app.post("/api/eval/token", wrap(async (req, res) => {
    const b = req.body || {};
    const id = await createUser({ name: b.name || "Eval user", diet: b.diet, allergens: b.allergens, city: b.city, budget: b.budget, address: b.address }, { isEval: true });
    res.json({ token: await issueToken(id, "eval") });
  }));

  /* ------------------------------------------------ commerce (M2) */
  app.get("/api/restaurants", requireUser, wrap(async (req, res) => {
    const f = req.query;
    res.json(await svc.listRestaurants(U(req), { cuisine: f.cuisine as string, veg_only: f.veg_only === "true", min_rating: f.min_rating ? Number(f.min_rating) : undefined, max_eta: f.max_eta ? Number(f.max_eta) : undefined }));
  }));
  app.get("/api/restaurants/:id/menu", requireUser, wrap(async (req, res) => res.json(await svc.getMenu(U(req), String(req.params.id), true))));
  app.post("/api/search", requireUser, wrap(async (req, res) => res.json(await svc.searchRestaurants(U(req), req.body || {}))));
  app.get("/api/suggestions", requireUser, wrap(async (req, res) => res.json(await svc.suggestions(U(req)))));
  app.get("/api/usual", requireUser, wrap(async (req, res) => res.json(await svc.usualOrder(U(req), req.query.restaurant as string))));

  app.get("/api/cart", requireUser, wrap(async (req, res) => res.json(await svc.viewCart(U(req)))));
  app.post("/api/cart/items", requireUser, wrap(async (req, res) => res.json(await svc.addToCart(U(req), req.body?.dish_id, req.body?.quantity ?? 1, !!req.body?.replace_cart))));
  app.patch("/api/cart/items/:dishId", requireUser, wrap(async (req, res) => res.json(await svc.updateCartItem(U(req), String(req.params.dishId), Number(req.body?.quantity)))));
  app.delete("/api/cart", requireUser, wrap(async (req, res) => res.json(await svc.clearCart(U(req)))));

  app.post("/api/orders/preview", requireUser, wrap(async (req, res) => res.json(await svc.previewOrder(U(req)))));
  app.post("/api/orders", requireUser, wrap(async (req, res) => res.status(201).json(await svc.placeOrder(U(req), req.body?.confirmation_id, !!req.body?.reconfirmed))));
  app.get("/api/orders", requireUser, wrap(async (req, res) => res.json(await svc.listOrders(U(req)))));
  app.get("/api/orders/:id", requireUser, wrap(async (req, res) => res.json(await svc.trackOrder(U(req), String(req.params.id)))));
  app.post("/api/orders/:id/cancel", requireUser, wrap(async (req, res) => res.json(await svc.cancelOrder(U(req), String(req.params.id), req.body?.reason))));

  /** G3: live order tracking over SSE (pushes on every status change). */
  app.get("/api/orders/:id/stream", requireUser, wrap(async (req, res) => {
    const user = U(req);
    let o = await svc.trackOrder(user, String(req.params.id));
    const send = sse(res);
    send("status", o);
    let last = o.status;
    const iv = setInterval(async () => {
      try {
        o = await svc.trackOrder(user, o.order_id);
        if (o.status !== last) { last = o.status; send("status", o); }
        else res.write(`: ping\n\n`);
        if (o.status === "DELIVERED" || o.status === "CANCELLED") { send("end", { status: o.status }); clearInterval(iv); res.end(); }
      } catch { clearInterval(iv); res.end(); }
    }, 2000);
    req.on("close", () => clearInterval(iv));
  }));

  /* ------------------------------------------------ group orders (bonus) */
  app.post("/api/group", requireUser, wrap(async (req, res) => {
    const code = crypto.randomBytes(5).toString("base64url");
    await q(`INSERT INTO group_carts (code, owner_id, expires_at) VALUES ($1,$2,now() + interval '6 hours')`, [code, U(req).id]);
    res.json({ code, expires_in_hours: 6 });
  }));
  const groupOwner = async (code: string) => {
    const g = await q1<any>(`SELECT owner_id FROM group_carts WHERE code=$1 AND expires_at > now()`, [code]);
    if (!g) throw new CommerceError("GROUP_NOT_FOUND", "This group link has expired or doesn't exist.", {}, 404);
    const owner = await q1<any>(`SELECT id,name,email,address,city,lat,lng,diet,allergens,budget FROM users WHERE id=$1`, [g.owner_id]);
    return { ...owner, allergens: owner.allergens || [] } as svc.User;
  };
  app.get("/api/group/:code", requireUser, wrap(async (req, res) => {
    const owner = await groupOwner(String(req.params.code));
    const cart = await svc.viewCart(owner);
    res.json({ host: owner.name, city: owner.city, is_host: owner.id === U(req).id, cart });
  }));
  app.post("/api/group/:code/items", requireUser, wrap(async (req, res) => {
    const owner = await groupOwner(String(req.params.code));
    const me = U(req);
    // the guest's own diet/allergens are enforced too, not just the host's
    const dish = await q1<any>(`SELECT * FROM dishes WHERE id=$1`, [String(req.body?.dish_id || "").toUpperCase()]);
    if (dish) {
      const s = safetyCheck(me, dish);
      if (!s.safe) throw new CommerceError("GUEST_PROFILE_CONFLICT", `${dish.name} is ${s.reasons.join(" and ")} for your profile.`);
    }
    res.json(await svc.addToCart(owner, req.body?.dish_id, req.body?.quantity ?? 1, false, me.name));
  }));

  /* ------------------------------------------------ Genie agent (M4) */
  app.post("/api/genie/chat", requireUser, async (req, res) => {
    const send = sse(res);
    const emit = (e: GenieEvent) => send(e.type, e);
    const ka = setInterval(() => res.write(`: ka\n\n`), 15000);
    try {
      await runGenie(U(req), String(req.body?.message || ""), emit, { threadId: req.body?.thread_id, prefer: req.body?.provider });
    } catch (e: any) {
      console.error("[genie]", e);
      emit({ type: "error", message: e instanceof CommerceError ? e.message : "Genie hit a problem talking to the model. Please try again." });
    } finally {
      clearInterval(ka);
      res.end();
    }
  });
  app.get("/api/genie/thread", requireUser, wrap(async (req, res) => {
    const row = await q1<any>(`SELECT messages FROM agent_threads WHERE id=$1 AND user_id=$2`, [`${U(req).id}:main`, U(req).id]);
    const msgs = (row?.messages || []).filter((m: any) => (m.role === "user" || m.role === "assistant") && m.content).map((m: any) => ({ role: m.role, content: m.content }));
    res.json({ messages: msgs });
  }));
  app.delete("/api/genie/thread", requireUser, wrap(async (req, res) => { await resetThread(U(req)); res.json({ ok: true }); }));

  /* ------------------------------------------------ voice (bonus) */
  app.post("/api/voice/stt", requireUser, express.raw({ type: () => true, limit: "12mb" }), wrap(async (req, res) => {
    const buf = req.body as Buffer;
    if (!buf?.length) return res.status(400).json({ error: "NO_AUDIO", message: "Send audio bytes as the request body." });
    res.json(await transcribeAny(buf, String(req.headers["content-type"] || "audio/webm"), req.query.lang as string));
  }));
  app.post("/api/voice/tts", requireUser, wrap(async (req, res) => {
    const out = await synthesize(String(req.body?.text || ""), req.body?.provider || "edge", req.body?.voice);
    res.set({ "Content-Type": out.mime, "X-TTS-Provider": out.provider, "Cache-Control": "no-store" }).send(out.audio);
  }));

  /* ------------------------------------------------ MCP (M3) */
  mountMcp(app);

  return httpServer;
}
