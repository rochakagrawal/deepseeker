#!/usr/bin/env bash
# What did the last turn decide, and was its search appropriate?
#
#   ./trace.sh              # newest finished turn, readable
#   ./trace.sh <turn-id>    # one turn, readable
#   ./trace.sh --json [id]  # the same record as JSON
#
# Reads the owner token from ~/.config/deepseeker/token. The endpoint is
# owner-only: diagnostics of a turn are not public.
set -euo pipefail

BASE="${DEEPSEEKER_BASE:-https://deepseeker-sync.rochak10.workers.dev}"
TOKEN_FILE="${DEEPSEEKER_TOKEN:-$HOME/.config/deepseeker/token}"

if [[ ! -f "$TOKEN_FILE" ]]; then
  echo "No token at $TOKEN_FILE" >&2
  exit 1
fi
TOKEN="$(tr -d '\n"' < "$TOKEN_FILE")"

FORMAT="text"
if [[ "${1:-}" == "--json" ]]; then
  FORMAT="json"
  shift
fi
TURN="${1:-latest}"

if [[ "$FORMAT" == "json" ]]; then
  curl -sS --max-time 30 \
    -H "authorization: Bearer $TOKEN" \
    "$BASE/v1/debug/trace/$TURN"
else
  curl -sS --max-time 30 \
    -H "authorization: Bearer $TOKEN" \
    "$BASE/v1/debug/trace/$TURN?format=text"
fi
echo
