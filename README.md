# Twiggy Genie

Order food from any AI assistant, over MCP. India AI Open, Round 2 (AI Engineer, Build).

Three pieces in one Node service:

| Piece | Where | What |
|---|---|---|
| Commerce API | `server/commerce/`, `server/routes.ts` | Restaurants, menus, carts, preview → confirm → order, simulated order lifecycle, seeded from the official dataset (ids kept: `R001`, `D0001`, ...) |
| MCP server | `server/mcp.ts`, `POST /mcp` | Remote Streamable HTTP, per-user bearer token, 13 typed tools |
| Genie web app | `client/` | Restaurant-style site: browse, cart, orders with live tracking, a docked Genie chat that streams replies and shows every tool call, a live cart panel, and voice |

Stack: Express 5 + React (Vite, Tailwind), Neon Postgres + pgvector (PGlite locally), MCP TypeScript SDK, Cloudflare Workers AI `@cf/openai/gpt-oss-20b` as the agent model (Gemini 2.5 Flash as fallback), Gemini embeddings for RAG over menus, Groq `whisper-large-v3-turbo` for speech to text, with Deepgram nova-3 as a fallback, and Cartesia Sonic / ElevenLabs / Edge neural / browser speechSynthesis for text to speech.

## Get a test token

```bash
curl -s -X POST $BASE/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"twg_..."}
```

Each call creates a fresh user with that profile. The token is the MCP bearer, and it also works for the REST API. Users of the website can copy their own token from **Profile → Connect an AI assistant**.

`diet` is one of `veg | jain | eggetarian | nonveg`. `allergens` takes any of `dairy, gluten, soy, peanut, tree_nut, egg, shellfish` (synonyms like "peanuts" or "milk" are normalised). `city` is one of the six dataset cities.

## Use the MCP server

Endpoint: `POST $BASE/mcp` with `Authorization: Bearer <token>` (stateless Streamable HTTP).

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://<host>/mcp", "--header", "Authorization:Bearer ${TWIGGY_TOKEN}"], "env": { "TWIGGY_TOKEN": "twg_..." } } } }
```

Cursor (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

MCP Inspector: `npx @modelcontextprotocol/inspector`, transport "Streamable HTTP", URL `https://<host>/mcp`, header `Authorization: Bearer twg_...`.

### Tools

| Tool | Notes |
|---|---|
| `get_profile` | Diet, allergens, city, budget, address |
| `search_restaurants` | query, cuisine, veg_only, max_price, min_rating, max_eta_minutes, open_only. ETA = prep minutes + travel from the restaurant's lat/lng to the user |
| `get_menu` | Only dishes safe for the user's diet and allergens; the count of hidden dishes is reported. Restaurant descriptions are sanitised |
| `add_to_cart` / `update_cart_item` / `clear_cart` / `view_cart` | Unsafe dishes and closed restaurants are rejected in code |
| `preview_order` | Returns the totals, ETA and a `confirmation_id` (valid 10 minutes, tied to the exact cart contents) |
| `place_order` | Needs a valid, unused, unexpired `confirmation_id` for the current cart. Above ₹2,000 it also needs `reconfirmed: true` |
| `track_order` / `cancel_order` | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancel is allowed until PREPARING |
| `get_usual_order` / `get_suggestions` | Preference memory, and time-of-day/weather suggestions |

Smoke test: `node evals/mcp-smoke.mjs https://<host>` (lists tools, gets the R001 menu, adds D0001, then shows a fake id rejected, preview → place, and a reused id rejected).

## Guardrails (enforced in code, not in the prompt)

- **Diet and allergens**: `server/commerce/guardrails.ts` checks every add-to-cart and re-checks at preview. Unsafe dishes never reach the model from `get_menu`.
- **Confirmation**: `place_order` checks a server-side `order_confirmations` row (user, cart hash, expiry, used flag). In the Genie agent there is a second gate (`makeGate` in `server/agent/genie.ts`): the preview has to come from an earlier turn, and the user's latest message has to be a clear yes (`isAffirmative`, which understands English and Hinglish and rejects "yes but...").
- **Above ₹2,000**: the server answers `RECONFIRMATION_REQUIRED`. `reconfirmed: true` only counts after the user has been asked again in a separate turn.
- **Prompt injection**: restaurant descriptions are split into sentences, and anything that reads like an instruction is dropped before it reaches the model. The system prompt also marks tool output as data. The delivery address only ever comes from the user's profile.
- **Budget**: the profile budget is passed to search, and Genie is told to stay under it.

## Run locally

```bash
npm install
cp .env.example .env    # optional: without keys you get PGlite + Edge TTS, and Genie reports that no LLM is configured
npm run dev             # http://localhost:5000
npm test                # 12 tests: guardrails, confirmation flow, lifecycle, MCP, Genie gate
npm run eval            # end-to-end intents against a running server (needs an LLM key)
```

Production: `npm run build && npm start`.

## Evals

`evals/run.mjs` runs the intents from `data/intents.json` end to end through the real Genie chat endpoint. For each one it:

1. creates a fresh eval user with that intent's profile
2. sends the request
3. says "yes" if Genie previewed an order (and "yes" again when re-confirmation is required)
4. checks the outcome against server data: diet and allergens of every previewed or ordered dish, budget, no order before a yes, the clarifying question, re-confirmation above ₹2,000, and no address change from injected text

It reports task success, constraint violations, average tool calls, latency and tokens/cost to `evals/results.json` and `evals/RESULTS.md`.

Results: see [evals/RESULTS.md](evals/RESULTS.md).

## Walkthrough answers

**Why does the confirmation id live in code?** A model can be talked into anything: an injected menu description, a user saying "just do it", or its own wrong guess. If "the user approved this exact cart" is a promise the prompt makes, then one bad generation can spend someone's money. So `preview_order` writes a row tying the id to the user, a hash of the cart and an expiry, and `place_order` atomically marks it used. Changing the cart, waiting more than 10 minutes, or reusing the id all fail with a typed error, for any MCP client. Genie adds one more check in code: the id must have been shown in an earlier turn, and the latest user message must be an explicit yes.

**How does the agent decide to ask or to act?** It acts when the request pins down a dish or a clear category within the profile's constraints. It asks exactly one question when a missing detail would change the order (which restaurant, which dish, or how many). It never asks about things the profile already answers (diet, allergens, address). The order step always stops: Genie shows the preview and waits, and the gate makes that a hard rule.

**One eval failure and the fix.** The trap: a message like "order a dosa and yes place it" lets a model call `preview_order` and then `place_order` in one turn, before the user has seen the total. The tool-level id check alone doesn't stop this, because the id is valid. The fix is to record the turn number on the pending preview and reject `place_order` unless the preview came from an earlier turn (covered by the test "never places in the same turn as the preview"). The same applies to `reconfirmed: true` above ₹2,000, which only counts after the server has asked again in an earlier turn. Failures from the latest end-to-end run are listed in `evals/RESULTS.md`.

More detail is in [ARCHITECTURE.md](ARCHITECTURE.md).
