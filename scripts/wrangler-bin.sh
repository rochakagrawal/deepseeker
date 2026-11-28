#!/usr/bin/env bash
# Where is wrangler on this machine?
#
# The deploy and diagnostics scripts used to hard-code one absolute path into a
# different checkout. That worked on the machine the app was built on and failed
# on every other one, which matters as soon as the repository is cloned
# somewhere else. Resolution order:
#
#   1. $WRANGLER, if set            (explicit override)
#   2. ./node_modules/.bin/wrangler (a local dev dependency)
#   3. wrangler on PATH             (a global install)
#   4. the shared checkout this app grew up in, if it is still there
#
# Sourced, not executed: it defines `wrangler_bin`.

wrangler_bin() {
  if [ -n "${WRANGLER:-}" ]; then
    printf '%s\n' "$WRANGLER"
    return 0
  fi
  local local_bin="$PWD/node_modules/.bin/wrangler"
  if [ -x "$local_bin" ]; then
    printf '%s\n' "$local_bin"
    return 0
  fi
  if command -v wrangler >/dev/null 2>&1; then
    command -v wrangler
    return 0
  fi
  local shared="${WRANGLER_SHARED:-$HOME/Vibe/repos/Vibe-website/VibeEntitlements/node_modules/.bin/wrangler}"
  if [ -x "$shared" ]; then
    printf '%s\n' "$shared"
    return 0
  fi
  echo "wrangler not found. Install it (npm i -D wrangler) or set WRANGLER=/path/to/wrangler." >&2
  return 1
}
