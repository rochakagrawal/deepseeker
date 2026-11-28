#!/bin/bash
# Deploy, but only if the checks pass. `./check.sh` is the gate; this script
# exists so the gate cannot be skipped by habit.
set -euo pipefail
cd "$(dirname "$0")"

./check.sh

# The chat-demo web app: build it and stage it under dist-app/app so the
# assets serve at /app while "/" and "/v1/*" still reach the Worker.
if [ -f webapp/package.json ]; then
  (cd webapp && npm run build >/dev/null 2>&1)
  rm -rf dist-app
  mkdir -p dist-app/app
  cp -R webapp/dist/. dist-app/app/
fi

# wrangler lives somewhere different on every machine; this finds it.
source scripts/wrangler-bin.sh
WRANGLER="$(wrangler_bin)"
if [ ! -x "$WRANGLER" ]; then
  echo "wrangler not found: $WRANGLER" >&2
  exit 1
fi

exec "$WRANGLER" deploy "$@"
