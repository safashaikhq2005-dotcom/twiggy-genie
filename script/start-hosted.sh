#!/usr/bin/env bash
# Maps the hosting platform's credential-proxy env vars to the app's <PROVIDER>_BASE_URL / _PROXY_TOKEN.
map() { local p=$1 h=$2; local u="CUSTOM_CRED_${h}_URL" k="CUSTOM_CRED_${h}_PROXY_AUTH_KEY";
  if [ -n "${!u:-}" ]; then export ${p}_BASE_URL="${!u}" ${p}_PROXY_TOKEN="${!k:-}"; echo "[creds] $p via proxy"; fi; }
map GEMINI GENERATIVELANGUAGE_GOOGLEAPIS_COM
map CLOUDFLARE API_CLOUDFLARE_COM
map GROQ API_GROQ_COM
map NEON API_C_5_AP_SOUTHEAST_1_AWS_NEON_TECH
map CARTESIA API_CARTESIA_AI
map ELEVENLABS API_ELEVENLABS_IO
map DEEPGRAM API_DEEPGRAM_COM
# non-secret ids (account id, db host) live in .env.hosted, which is not committed
[ -f .env.hosted ] && set -a && . ./.env.hosted && set +a
export CARTESIA_VOICE_ID="${CARTESIA_VOICE_ID:-9626c31c-bec5-4cca-baa8-f8ba9e84c8bc}"
export NODE_ENV=production PORT="${PORT:-5000}"
exec node dist/index.cjs
