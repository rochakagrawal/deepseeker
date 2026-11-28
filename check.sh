#!/bin/bash
# Local CI: everything a push should pass before it reaches the Worker.
# GitHub holds the source; this is the gate that runs before a push.
set -euo pipefail
cd "$(dirname "$0")"

echo "→ syntax"
for file in src/*.js src/lib/*.js; do
  node --check "$file"
done

echo "→ page script"
# The whole UI is one inline script. A syntax error there ships a blank app,
# so the gate parses it exactly as the browser would.
python3 - <<'EOF'
import re, subprocess, sys, tempfile
html = open("src/pwa.html", encoding="utf-8").read()
blocks = re.findall(r"<script[^>]*>(.*?)</script>", html, re.S)
if not blocks:
    sys.exit("no inline script found in pwa.html")
for index, block in enumerate(blocks):
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as handle:
        handle.write(block)
        path = handle.name
    result = subprocess.run(["node", "--check", path], capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"pwa.html script block {index + 1} does not parse:\n{result.stderr}")
print(f"  {len(blocks)} script block(s) parse")
EOF

echo "→ tests"
node --test tests/*.test.js

echo "→ invariants"
# The recurring bug classes, checked as source invariants. Tests catch what the
# code does; this catches what the code says (stale model ids, a required card
# that cannot be drawn, an index into a list nobody renders).
./scripts/audit.sh

echo "→ lint"
if command -v oxlint >/dev/null 2>&1; then
  oxlint src
else
  echo "  (oxlint not installed; skipping)"
fi

echo "✓ all checks passed"
