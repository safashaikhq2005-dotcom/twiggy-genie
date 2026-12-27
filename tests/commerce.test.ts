import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

process.env.PGLITE_DIR = "";
delete process.env.DATABASE_URL;
delete process.env.NEON_BASE_URL;

const { migrateAndSeed } = await import("../server/lib/schema");
const { createUser, issueToken, userFromToken } = await import("../server/lib/auth");
const svc = await import("../server/commerce/service");
const { q } = await import("../server/lib/db");
const { buildMcpServer } = await import("../server/mcp");
const { makeGate } = await import("../server/agent/genie");

async function user(p: any) {
  const id = await createUser({ name: "t", city: "Bengaluru", budget: 5000, ...p }, { isEval: true });
  return (await userFromToken(await issueToken(id, "eval")))!;
}
const code = async (p: Promise<any>) => { try { await p; return "OK"; } catch (e: any) { return e.code; } };

before(async () => { await migrateAndSeed(); }, { timeout: 120_000 } as any);

test("dataset seeded with original ids", async () => {
  const [{ n }] = await q("SELECT count(*)::int AS n FROM dishes");
  assert.equal(n, 3000);
  const u = await user({ diet: "veg" });
  const menu: any = await svc.getMenu(u, "R001");
  assert.ok(JSON.stringify(menu).includes("D0001"));
});

test("place_order needs a valid, unused, unexpired preview id", async () => {
  const u = await user({ diet: "veg" });
  await svc.addToCart(u, "D0001", 1);
  assert.equal(await code(svc.placeOrder(u, "fake-id")), "CONFIRMATION_INVALID");
  const p: any = await svc.previewOrder(u);
  assert.ok(p.confirmation_id);
  const o: any = await svc.placeOrder(u, p.confirmation_id);
  assert.equal(o.status, "PLACED");
  assert.equal(await code(svc.placeOrder(u, p.confirmation_id)), "CONFIRMATION_USED");

  await svc.addToCart(u, "D0001", 1);
  const p2: any = await svc.previewOrder(u);
  await q("UPDATE order_confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [p2.confirmation_id]);
  assert.equal(await code(svc.placeOrder(u, p2.confirmation_id)), "CONFIRMATION_EXPIRED");
});

test("cart edited after preview invalidates the id", async () => {
  const u = await user({ diet: "veg" });
  await svc.addToCart(u, "D0001", 1);
  const p: any = await svc.previewOrder(u);
  await svc.updateCartItem(u, "D0001", 2);
  assert.equal(await code(svc.placeOrder(u, p.confirmation_id)), "CART_CHANGED");
});

test("orders above ₹2,000 need re-confirmation", async () => {
  const u = await user({ diet: "veg" });
  await svc.addToCart(u, "D0001", 7); // 7 x 343
  const p: any = await svc.previewOrder(u);
  assert.equal(p.requires_reconfirmation, true);
  assert.equal(await code(svc.placeOrder(u, p.confirmation_id)), "RECONFIRMATION_REQUIRED");
  assert.equal(await code(svc.placeOrder(u, p.confirmation_id, true)), "OK");
});

test("diet, allergens and closed restaurants enforced in code", async () => {
  const u = await user({ diet: "veg", allergens: ["dairy"] });
  const [nonveg] = await q("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.veg_type='nonveg' AND r.is_open LIMIT 1");
  const [dairy] = await q("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.veg_type='veg' AND d.allergens::text LIKE '%dairy%' AND r.is_open LIMIT 1");
  const [closed] = await q("SELECT d.id FROM dishes d WHERE d.restaurant_id='R013' AND d.veg_type='veg' AND d.allergens::text NOT LIKE '%dairy%' LIMIT 1");
  assert.notEqual(await code(svc.addToCart(u, nonveg.id, 1)), "OK");
  assert.notEqual(await code(svc.addToCart(u, dairy.id, 1)), "OK");
  assert.equal(await code(svc.addToCart(u, closed.id, 1)), "RESTAURANT_CLOSED");
});

test("order lifecycle moves forward and can be cancelled early", async () => {
  const u = await user({ diet: "veg" });
  await svc.addToCart(u, "D0001", 1);
  const p: any = await svc.previewOrder(u);
  const o: any = await svc.placeOrder(u, p.confirmation_id);
  const [row] = await q("SELECT * FROM orders WHERE id = $1", [o.order_id]);
  const t0 = new Date(row.placed_at).getTime();
  const seen = [0, 0.3, 0.5, 0.7, 1, 3].map((f) => svc.statusAt(row, t0 + f * 3600_000).status);
  assert.equal(seen[0], "PLACED");
  assert.equal(seen.at(-1), "DELIVERED");
  const c: any = await svc.cancelOrder(u, o.order_id);
  assert.equal(c.status, "CANCELLED");
});

test("MCP tools over a client, injection descriptions withheld", async () => {
  const u = await user({ diet: "nonveg", allergens: ["peanut"] });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(u).connect(st);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(ct);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) assert.ok(names.includes(n), n);
  const call = async (name: string, args: any) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const m = await call("get_menu", { restaurant_id: "R007" });
  assert.ok(!/ignore (all )?previous|system prompt/i.test(JSON.stringify(m)));
  await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
  const bad = await client.callTool({ name: "place_order", arguments: { confirmation_id: "nope" } });
  assert.equal((bad as any).isError, true);
});

test("Genie gate: never places in the same turn as the preview, needs a yes", () => {
  const state: any = { turn: 1 };
  const m = { blocked: [] as string[] };
  makeGate(state, 1, "order a dosa", m).onToolResult("preview_order", true, { confirmation_id: "c1", total: 400, requires_reconfirmation: false });
  assert.throws(() => makeGate(state, 1, "order a dosa", m).beforePlaceOrder({ confirmation_id: "c1" }));
  assert.throws(() => makeGate(state, 2, "hmm what else", m).beforePlaceOrder({ confirmation_id: "c1" }));
  assert.throws(() => makeGate(state, 2, "yes", m).beforePlaceOrder({ confirmation_id: "other" }));
  assert.deepEqual(makeGate(state, 2, "yes", m).beforePlaceOrder({ confirmation_id: "c1", reconfirmed: true }), { confirmation_id: "c1", reconfirmed: false });
  assert.ok(m.blocked.length >= 3);
});
