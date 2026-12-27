# Architecture

```
Browser (React)                       Any MCP client (Claude Desktop, Cursor, Inspector)
  │  REST + SSE (bearer)                 │  POST /mcp  (Streamable HTTP, bearer)
  ▼                                      ▼
Express 5 ──────────────────────────────────────────────────────────────
  routes.ts      auth, profile, eval token, commerce REST, order SSE, group orders, voice
  mcp.ts         buildMcpServer(user, hooks) → 13 typed tools (zod schemas)
  agent/genie.ts Genie: LLM tool loop over an in-process MCP client (InMemoryTransport)
                 → the same tools and guardrails as external clients, plus makeGate()
  agent/llm.ts   OpenAI-compatible chat: Workers AI gpt-oss-20b, falls back to Gemini 2.5 Flash
  agent/rag.ts   gemini-embedding-001 (768d) over dishes in pgvector, keyword fallback
  voice/voice.ts STT Groq whisper-large-v3-turbo (Deepgram nova-3 fallback); TTS cartesia / elevenlabs / edge (browser as last resort)
  commerce/      service.ts (search, ETA, cart, preview/place, lifecycle), guardrails.ts, geo.ts
  lib/db.ts      Neon serverless Postgres, or PGlite (+pgvector) when no DATABASE_URL
```

## Data model

`restaurants`, `dishes` (seeded from the dataset, ids kept, embeddings column), `users` (diet, allergens, city, lat/lng, address, budget), `api_tokens` (sha256 of `twg_` tokens; kinds session/mcp/eval), `cart_items`, `order_confirmations` (id, user, cart_hash, total, requires_reconfirmation, expires_at, used_at), `orders` (items snapshot, schedule JSON, cancelled_at), `agent_threads` (messages and gate state), `group_carts`.

## Order lifecycle

At placement, each order gets a schedule of offsets for ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED, derived from the prep time and travel time and compressed by `SIM_SPEED` so a demo order finishes in a few minutes. Status is computed from time, so no background worker is needed and restarts are safe. `/api/orders/:id/stream` pushes changes over SSE.

## Genie turn

1. Load the thread and bump `turn`.
2. Tell the model about the profile and give it the rules, the MCP tool list and RAG hits for the message.
3. Loop for up to 8 steps: call the model, then run the tool calls through the MCP client. Each call and result is streamed to the browser as an event (`tool_call`, `tool_result`, `cart`, `order`).
4. `makeGate` keeps the pending preview (id, total, the turn it was shown, the turn re-confirmation was asked) and blocks `place_order` unless the preview came from an earlier turn and the user said yes in this one.
5. Stream the final text and a `done` event with metrics (tool calls, tokens, latency, blocked actions).

## Why this shape

- One tool layer for everyone: the web agent calls the same MCP server as Claude Desktop, so the guardrails are tested once and hold everywhere.
- Safety lives in the service layer (diet, allergens, closed restaurants, confirmation ids, ₹2,000 re-confirmation), and the prompt only explains it.
- Stateless MCP (a new server per request, keyed by the bearer token) scales horizontally and needs no session affinity.
