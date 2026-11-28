#!/usr/bin/env bash
# Export the turn diagnostics for review.
#
#   ./scripts/export-logs.sh [limit]
#
# Writes two files under logs/:
#   traces.json  the raw records, newest first
#   traces.md    a readable summary per turn
#
# The data lives in D1 (trace_log, one row per turn, capped at 300 a day). This
# script is how it leaves the database: run it before handing the repository to
# a reviewer, and commit the output if the reviewer needs it in the repo.
set -euo pipefail
cd "$(dirname "$0")/.."

LIMIT="${1:-100}"
# wrangler lives somewhere different on every machine; this finds it.
source "$(dirname "$0")/wrangler-bin.sh"
WRANGLER="$(wrangler_bin)"
mkdir -p logs

"$WRANGLER" d1 execute deepseeker-sync --remote --json \
  --command "select turn_id, question, tool, decision, created_at, json from trace_log order by created_at desc limit ${LIMIT}" \
  > /tmp/deepseeker-traces.json

python3 - <<'PY'
import json, datetime, pathlib

rows = json.load(open("/tmp/deepseeker-traces.json"))[0]["results"]
out = []
for row in rows:
    try:
        trace = json.loads(row["json"])
    except Exception:
        continue
    out.append({"turn": row["turn_id"], "at": row["created_at"], "question": row["question"], "trace": trace})
pathlib.Path("logs/traces.json").write_text(json.dumps(out, indent=2) + "\n")

lines = ["# Turn diagnostics", "", f"{len(out)} turns, newest first. Raw records in traces.json.", ""]
for item in out:
    t = item["trace"]
    when = datetime.datetime.utcfromtimestamp(item["at"] / 1000).strftime("%d %b %H:%M UTC")
    route = t.get("route", {})
    plan = t.get("plan", {})
    outcome = t.get("outcome", {})
    searches = sum(1 for e in t.get("events", []) if e.get("kind") == "search")
    reads = sum(1 for e in t.get("events", []) if e.get("kind") == "read")
    models = [e for e in t.get("events", []) if e.get("kind") == "model"]
    lines.append(f"## {item['turn'][:8]} · {when}")
    lines.append("")
    lines.append(f"- question: {item['question'][:180]}")
    lines.append(f"- route: {route.get('decision', '?')} · tool {route.get('tool', '?')} · classifier {route.get('classifier', '?')}")
    lines.append(f"- plan: presentation {plan.get('presentation', '?')} · evidence {plan.get('evidence', {}).get('mode', '?')} · required {plan.get('evidence', {}).get('required')}")
    lines.append(f"- work: {searches} searches · {reads} pages · {len(models)} model calls")
    for call in models:
        lines.append(f"  - {call.get('model', '?')} · {call.get('effort', '?')} · {round(call.get('ms', 0) / 1000, 1)}s")
    lines.append(f"- end: {outcome.get('status', '?')} · {round(outcome.get('ms', 0) / 1000, 1)}s · {outcome.get('answerWords', 0)} words · {outcome.get('sources', 0)} sources")
    if outcome.get("verification"):
        lines.append(f"- verify: ok={outcome['verification'].get('ok')} missing={outcome['verification'].get('missing')}")
    lines.append("")
pathlib.Path("logs/traces.md").write_text("\n".join(lines) + "\n")
print(f"exported {len(out)} turns")
PY
