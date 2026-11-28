#!/usr/bin/env bash
# The audit for the mistakes that keep recurring.
#
#   ./scripts/audit.sh
#
# Each check below is a bug that shipped at least once. They are cheap, they run
# in a second, and they are the class of thing a code review finds only if it
# knows what to look for. `check.sh` runs the tests; this runs the invariants.
set -uo pipefail
cd "$(dirname "$0")/.."
failures=0

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

echo "1. Helper model ids live in one place"
extra=$(grep -rn "gpt-oss\|qwen/qwen[0-9]\|gemini-[0-9]" src --include=*.js | grep -v "src/lib/models.js" | wc -l | tr -d ' ')
[ "$extra" = "0" ] && pass "no model id outside lib/models.js" || fail "$extra model id literals outside lib/models.js"

echo "2. A keyboard index always matches the rendered list"
bad=$(grep -rn "sessions\[use\(Mobile\)\?SiderKeys" webapp/src/app/App.tsx webapp/src/components/sider/*.tsx | wc -l | tr -d ' ')
[ "$bad" = "0" ] && pass "no raw sessions[index] in the sider or App" || fail "$bad raw sessions[index] uses"

echo "3. A required card can actually be drawn"
node - <<'EOF'
const { readFileSync } = require("node:fs");
const src = readFileSync("src/lib/plan.js", "utf8");
const block = src.slice(src.indexOf("const CARD_FOR = {"), src.indexOf("};", src.indexOf("const CARD_FOR = {")));
const bad = [...block.matchAll(/(\w+): \{[^}]*cards: \[[^\]]*\][^}]*required: true/g)]
  .filter((match) => /cards: \[\]/.test(match[0]))
  .map((match) => match[1]);
if (bad.length > 0) {
  console.log(`  FAIL  required with no card: ${bad.join(", ")}`);
  process.exit(1);
}
console.log("  ok    every required presentation names a card");
EOF
[ $? -ne 0 ] && failures=$((failures + 1))

echo "4. One definition of a questionnaire"
count=$(grep -rn "numbered.*match\|match(/^\\\\s\*\\\\d+" src/lib/intent.js src/lib/evidence.js | wc -l | tr -d ' ')
[ "$count" -le 2 ] && pass "one detector, one caller" || fail "$count questionnaire detectors"

echo "5. The classifier sees the end of a long message"
grep -q "text.slice(-400)" src/lib/intent.js && pass "head and tail excerpt" || fail "classifier only sees the head"

echo "6. Evidence has a default path for every intent"
grep -q "follow_up" src/lib/evidence.js && pass "follow ups and clarifications can be self contained" || fail "follow up/clarify fall through to a web check"

echo "7. Every card fence the plan requires has a client renderer"
node - <<'EOF'
const { readFileSync } = require("node:fs");
const text = readFileSync("src/lib/text.js", "utf8");
const renderer = readFileSync("webapp/src/components/markdown/MarkdownAstRenderer.tsx", "utf8");
const block = text.slice(text.indexOf("const CARD_FENCES = new Set(["), text.indexOf("]);", text.indexOf("const CARD_FENCES = new Set([")));
const fences = [...block.matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
const missing = fences.filter((fence) => !renderer.includes(`'${fence}'`) && !renderer.includes(`${fence}:`));
if (missing.length > 0) {
  console.log(`  FAIL  no renderer for: ${missing.join(", ")}`);
  process.exit(1);
}
console.log("  ok    every fence has a renderer");
EOF
[ $? -ne 0 ] && failures=$((failures + 1))

echo "8. Diagnostics are bounded and never pruned"
grep -q "LOG_WRITES_PER_DAY = 300" src/index.js && pass "300 log rows a day" || fail "log budget changed"
grep -rq "DELETE FROM trace_log" src && fail "a prune is back" || pass "no prune"

echo "9b. Every model constant is imported where it is used"
missing=$(python3 - <<'EOF'
import pathlib, re
bad = []
for path in pathlib.Path("src").rglob("*.js"):
    text = path.read_text()
    if path.name == "models.js":
        continue
    for name in ("GROQ_MODELS", "GEMINI_MODELS", "WRITER_MODEL_IDS", "MODEL_LABELS"):
        if re.search(rf"\b{name}\b", text) and f"{name}" not in text.split("\n")[0:40].__str__():
            # Any import line mentioning it counts.
            if not re.search(rf"import[^;]*\b{name}\b", text):
                bad.append(f"{path}:{name}")
print("\n".join(bad))
EOF
)
[ -z "$missing" ] && pass "no undefined model constants" || fail "used without import: $missing"

echo "9. No retired provider ids"
grep -rEq "model[^\n]*\"(llama-3.3-70b-versatile|qwen/qwen3-32b|deepseek-v4-pro)\"" src --include=*.js && fail "a retired model id is used" || pass "no retired ids used"

echo "10. A checkout works on a machine that is not this one"
# Absolute home paths in scripts tied every deploy and log export to one Mac.
# A clone elsewhere could not even find wrangler.
homes=$(grep -rn "/Users/" scripts/ *.sh 2>/dev/null | grep -v "scripts/wrangler-bin.sh" | wc -l | tr -d ' ')
[ "$homes" = "0" ] && pass "no absolute home paths in scripts" || fail "$homes absolute home path(s) in scripts"

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "all invariants hold"
