#!/usr/bin/env bash
# Read the last turns and name the ones that went wrong.
#
#   ./scripts/anomalies.sh [limit]
#
# This is the self-check after a conversation: no judgement, just the shapes a
# broken turn leaves in its record. It reads the same trace_log that `trace.sh`
# prints, and it exits non-zero when anything is flagged, so it can gate a push.
set -uo pipefail
cd "$(dirname "$0")/.."

LIMIT="${1:-100}"
WRANGLER="${WRANGLER:-/Users/rochakandshagun/Vibe/repos/Vibe-website/VibeEntitlements/node_modules/.bin/wrangler}"

"$WRANGLER" d1 execute deepseeker-sync --remote --json \
  --command "select turn_id, question, created_at, json from trace_log order by created_at desc limit ${LIMIT}" \
  > /tmp/deepseeker-anomalies.json 2>/dev/null

python3 - "${LIMIT}" <<'PY'
import json, sys, datetime

limit = sys.argv[1]
rows = json.load(open("/tmp/deepseeker-anomalies.json"))[0]["results"]
problems = []
checked = 0

for row in rows:
    try:
        trace = json.loads(row["json"])
    except Exception:
        continue
    checked += 1
    outcome = trace.get("outcome") or {}
    plan = trace.get("plan") or {}
    route = trace.get("route") or {}
    events = trace.get("events") or []
    # Count research CALLS, not the queries inside one: a decomposed
    # question legitimately runs several searches in one call.
    searches = sum(
        1
        for e in events
        if e.get("kind") == "tool" and e.get("name") in ("research", "web_search")
    )
    failed_tools = [e.get("name") for e in events if e.get("kind") == "tool" and e.get("ok") is False]
    failed_models = [e.get("model") for e in events if e.get("kind") == "model" and e.get("failed")]
    reasons = []

    if outcome.get("verification") and outcome["verification"].get("ok") is False:
        reasons.append(f"verify failed {outcome['verification'].get('missing')}")
    needed = bool((plan.get("evidence") or {}).get("required"))
    if needed and not outcome.get("sources"):
        reasons.append("evidence required, no sources")
    if searches > 2:
        reasons.append(f"{searches} research calls")
    if route.get("classifier") == "fallback":
        reasons.append("classifier fell back")
    if (outcome.get("claims") or {}).get("unsupported"):
        reasons.append(f"{outcome['claims']['unsupported']} unsupported figures")
    if (outcome.get("ms") or 0) > 60000:
        reasons.append(f"{round(outcome['ms']/1000)}s")
    if outcome.get("status") == "done" and (outcome.get("answerWords") or 0) < 30:
        reasons.append(f"{outcome.get('answerWords')} words")
    if failed_tools:
        reasons.append(f"tools failed: {', '.join(sorted(set(failed_tools)))}")
    if failed_models:
        reasons.append(f"model calls failed: {', '.join(sorted(set(filter(None, failed_models))))}")

    if reasons:
        when = datetime.datetime.utcfromtimestamp(row["created_at"] / 1000).strftime("%d %b %H:%M")
        problems.append((when, row["turn_id"][:8], (row.get("question") or "").replace("\n", " ")[:60], reasons))

print(f"checked {checked} of the last {limit} turns\n")
if not problems:
    print("no anomalies")
    sys.exit(0)
for when, turn, question, reasons in problems:
    print(f"{when}  {turn}  {question}")
    print(f"          {' · '.join(reasons)}")
print(f"\n{len(problems)} turn(s) flagged")
sys.exit(1)
PY
