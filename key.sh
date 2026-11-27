#!/bin/bash
# Store a Worker secret without ever putting the key on the command line.
#
#   ./key.sh LTA_ACCOUNT_KEY        # prompts; each pasted character shows *
#   ./key.sh --all                  # every key this app can use
#   ./key.sh --list                 # which secrets are already set
#
# Paste with Cmd+V and each character prints an asterisk, so you can see that
# something landed. Backspace works. The value never touches disk or history.

set -e
cd "$(dirname "$0")"
WRANGLER="/Users/rochakandshagun/Vibe/repos/Vibe-website/VibeEntitlements/node_modules/.bin/wrangler"

read_secret() {
  local name="$1" value="" char
  printf "Paste %s (Enter to skip): " "$name"
  while IFS= read -rsn1 char; do
    if [[ -z "$char" ]]; then
      break
    elif [[ "$char" == $'\x7f' || "$char" == $'\b' ]]; then
      if [[ -n "$value" ]]; then
        value="${value%?}"
        printf '\b \b'
      fi
    else
      value+="$char"
      printf '*'
    fi
  done
  echo

  if [[ -z "$value" ]]; then
    echo "  skipped — nothing entered"
    return 1
  fi
  printf '%s' "$value" | "$WRANGLER" secret put "$name" >/dev/null 2>&1
  echo "  ✓ $name stored (${#value} characters)"
  return 0
}

case "$1" in
  --list)
    echo "Secrets on the Worker:"
    "$WRANGLER" secret list 2>/dev/null | python3 -c "
import json, sys
try:
    names = sorted(item['name'] for item in json.load(sys.stdin))
except Exception:
    names = []
print('  ' + ', '.join(names) if names else '  (none)')
"
    ;;
  --all)
    echo "Press Enter to skip any you do not have."
    echo
    for name in LTA_ACCOUNT_KEY DATA_GOV_SG_KEY GITHUB_TOKEN CLOUDFLARE_API_TOKEN; do
      read_secret "$name" || true
    done
    echo
    echo "Done. ./key.sh --list shows what is stored."
    ;;
  "")
    echo "usage: ./key.sh NAME | --all | --list"
    exit 1
    ;;
  *)
    read_secret "$1"
    ;;
esac
