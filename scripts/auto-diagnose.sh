#!/usr/bin/env bash
# The 15-minute check.
#
#   ./scripts/auto-diagnose.sh [minutes]
#
# Reads the turns recorded in the last N minutes (default 15), decides whether
# any of them show a defect, and posts the result to the Worker so the Settings
# panel can show it from any device. Writes diagnostics/latest.json for the
# agent that will act on the findings.
#
# Exit 0: nothing to fix. Exit 2: findings worth acting on. Exit 1: the check
# itself failed (no token, no wrangler, Worker unreachable).
#
# After fixing, the same run is closed with:
#
#   ./scripts/auto-diagnose.sh --reuse --status fixed \
#       --summary "what changed" --fix "commit abc123: what it fixed"
set -euo pipefail
cd "$(dirname "$0")/.."

MINUTES="${1:-15}"
if ! [[ "$MINUTES" =~ ^[0-9]+$ ]]; then MINUTES=15; fi
export MINUTES DIAG_BASE="${DEEPSEEKER_BASE:-}"
BASE="${DEEPSEEKER_BASE:-https://deepseeker-sync.rochak10.workers.dev}"
TOKEN_FILE="${DEEPSEEKER_TOKEN:-$HOME/.config/deepseeker/token}"
if [ ! -f "$TOKEN_FILE" ]; then
  echo "auto-diagnose: no token at $TOKEN_FILE" >&2
  exit 1
fi
TOKEN="$(tr -d '\n"' < "$TOKEN_FILE")"

source scripts/wrangler-bin.sh
WRANGLER="$(wrangler_bin)"

SINCE=$(( $(date +%s)000 - MINUTES * 60 * 1000 ))
"$WRANGLER" d1 execute deepseeker-sync --remote --json \
  --command "select turn_id, question, created_at, json from trace_log where created_at >= ${SINCE} order by created_at asc" \
  > /tmp/deepseeker-auto.json 2>/dev/null

mkdir -p diagnostics

python3 - "$@" <<'PY'
import datetime
import json
import os
import pathlib
import sys
import urllib.request

args = sys.argv[1:]
reuse = "--reuse" in args
status_override = ""
summary_override = ""
fixes = []
index = 0
while index < len(args):
    value = args[index + 1] if index + 1 < len(args) else ""
    if args[index] == "--status":
        status_override = value
        index += 2
    elif args[index] == "--summary":
        summary_override = value
        index += 2
    elif args[index] == "--fix":
        fixes.append(value)
        index += 2
    elif args[index] == "--reuse":
        index += 1
    else:
        index += 1

latest_path = pathlib.Path("diagnostics/latest.json")
previous = {}
if reuse and latest_path.exists():
    try:
        previous = json.loads(latest_path.read_text())
    except Exception:
        previous = {}

base = os.environ.get("DEEPSEEKER_BASE", "https://deepseeker-sync.rochak10.workers.dev").rstrip("/")
token = open(os.path.expanduser("~/.config/deepseeker/token")).read().strip().strip('"')

def post(report):
    request = urllib.request.Request(
        base + "/v1/diagnostics/report",
        data=json.dumps(report).encode(),
        headers={
            "authorization": "Bearer " + token,
            "content-type": "application/json",
            "user-agent": "Mozilla/5.0 DeepSeeker/auto-diagnose",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        response.read()

run_id = previous.get("id") or f"auto-{datetime.datetime.utcnow().strftime('%Y%m%dT%H%M%S')}"
started_at = previous.get("startedAt") or int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)
window_ms = previous.get("windowMs") or int(os.environ.get("MINUTES", "15") or 15) * 60 * 1000
if not reuse:
    # The panel can show "running" while the check reads the traces. If this
    # row stays running, the Mac job died — which is itself information.
    try:
        post(
            {
                "id": run_id,
                "startedAt": started_at,
                "finishedAt": 0,
                "status": "running",
                "windowMs": window_ms,
                "turns": 0,
                "findings": [],
                "fixes": [],
                "summary": "checking the last %s minutes" % (window_ms // 60000),
            }
        )
    except Exception:
        pass

raw = json.load(open("/tmp/deepseeker-auto.json"))
rows = (raw[0]["results"] if raw else []) or []

findings = []
turns = 0
for row in rows:
    try:
        trace = json.loads(row.get("json") or "{}")
    except Exception:
        continue
    turns += 1
    # The full id: ./trace.sh needs the whole thing, and a prefix failed it.
    turn = row.get("turn_id") or ""
    question = (row.get("question") or "").replace("\n", " ")[:90]
    outcome = trace.get("outcome") or {}
    plan = trace.get("plan") or {}
    route = trace.get("route") or {}
    events = trace.get("events") or []

    def add(severity, kind, title, detail=""):
        findings.append(
            {
                "severity": severity,
                "kind": kind,
                "turn": turn,
                "question": question,
                "title": title,
                "detail": str(detail)[:300],
            }
        )

    verification = outcome.get("verification") or {}
    if verification.get("ok") is False:
        missing = verification.get("missing") or []
        forbidden = verification.get("forbidden") or []
        unexpected = verification.get("unexpected") or []
        if missing:
            add("high", "card_missing", "the answer did not contain the required card", ", ".join(map(str, missing)))
        if forbidden:
            add("high", "forbidden_card", "the answer contained a card the plan forbids", ", ".join(map(str, forbidden)))
        if unexpected:
            add("high", "unexpected_card", "the answer contained an unsolicited structured card", ", ".join(map(str, unexpected)))

    if outcome.get("status") == "error":
        add("high", "turn_error", "the turn ended in an error", outcome.get("error"))

    if outcome.get("sources") == 0 and (plan.get("evidence") or {}).get("required"):
        add("high", "no_source", "a checkable answer had no sources")

    claims = outcome.get("claims") or {}
    if claims.get("contradicted"):
        add("high", "contradicted", "a claim contradicts its own evidence", f"{claims['contradicted']} claim(s)")

    ms = int(outcome.get("ms") or 0)
    # The free Groq writer waits for its minute between parts; a 100 s answer
    # there is expected, not a defect. Only flag it if it runs away.
    long_writer = str(trace.get("writer") or "") == "openai/gpt-oss-120b"
    if ms > (180000 if long_writer else 75000):
        add("medium", "slow_turn", "the turn took too long", f"{round(ms / 1000)} s")
    elif ms > 45000:
        add("low", "slow_turn", "the turn took over 45 seconds", f"{round(ms / 1000)} s")

    rounds = int(outcome.get("rounds") or 0)
    calls = int(outcome.get("calls") or 0)
    if rounds >= 4 and calls >= 10:
        add("medium", "heavy_turn", "the turn used four or more model rounds", f"{rounds} rounds, {calls} calls")

    words = int(outcome.get("answerWords") or 0)
    if words < 12 and outcome.get("status") == "done":
        add("medium", "empty_answer", "the answer was almost empty", f"{words} words")

    prose = plan.get("prose") or {}
    target = int(prose.get("targetWords") or prose.get("maxWords") or 0)
    depth = str(prose.get("depth") or "")
    if outcome.get("status") == "done" and target >= 1000 and words < target * 0.5:
        add("medium", "shallow_answer", "a detailed answer was less than half its coverage target", f"{words} of about {target} words")
    if outcome.get("status") == "done" and "sections" in outcome and depth in ("detailed", "exhaustive") and int(outcome.get("sections") or 0) < 2:
        add("medium", "unstructured_answer", "a detailed answer had fewer than two sections", f"{outcome.get('sections') or 0} sections")

    visual_cards = {"place", "gallery", "map", "flight", "transit", "chart", "flow", "architecture", "mermaid", "infographic"}
    cards = set(outcome.get("cards") or [])
    presentation = str(plan.get("presentation") or "")
    if verification.get("ok") is not False and presentation == "text" and cards & visual_cards:
        add("high", "unsolicited_card", "a text-plan answer contained an unsolicited visual card", ", ".join(sorted(cards & visual_cards)))
    if verification.get("ok") is not False and presentation == "photo" and "gallery" in cards:
        add("medium", "unsolicited_gallery", "a single-photo answer contained a gallery")
    researched = any(event.get("kind") == "tool" and event.get("name") == "research" for event in events)
    if researched and "readPages" in outcome and int(outcome.get("sources") or 0) >= 4 and int(outcome.get("readPages") or 0) == 0:
        add("medium", "snippet_only_evidence", "the citation list is mostly snippets, not pages the engine read", f"{outcome.get('sources')} sources, 0 full pages")

    seen = set()
    for event in events:
        if event.get("kind") == "search":
            query = " ".join(str(event.get("query") or "").lower().split())
            if query and query in seen:
                add("medium", "duplicate_search", "the same search ran twice in one turn", event.get("query"))
            seen.add(query)
            question_norm = " ".join(str(row.get("question") or "").lower().split())
            if len(query) > 90 and question_norm.startswith(query[:80]):
                add("low", "question_as_query", "the search query was the whole question", query[:120])
        if event.get("kind") == "tool" and event.get("ok") is False:
            add("medium", "tool_error", f"the {event.get('name')} tool failed", event.get("error"))

    classifier = str(route.get("classifier") or "")
    if classifier and not classifier.startswith("qwen/"):
        add("low", "classifier_fallback", "the classifier fell back off its first model", classifier)

# One finding per kind and turn is enough; a long turn can repeat a symptom.
unique = []
seen = set()
for finding in findings:
    key = (finding["kind"], finding["turn"])
    if key in seen:
        continue
    seen.add(key)
    unique.append(finding)
findings = unique

high = sum(1 for f in findings if f["severity"] == "high")
status = "issues" if findings else "ok"

if reuse and previous:
    run_id = previous.get("id") or ""
    started_at = previous.get("startedAt") or 0
    findings = previous.get("findings") or findings
    turns = previous.get("turns") or turns
    window_ms = previous.get("windowMs") or 0
    fixes = (previous.get("fixes") or []) + fixes
    status = status_override or ("fixed" if fixes else previous.get("status") or "ok")
    summary = summary_override or previous.get("summary") or ""
else:
    summary = summary_override or (
        f"{turns} turn(s), {len(findings)} finding(s), {high} high"
        if findings
        else f"{turns} turn(s), nothing to fix"
    )

report = {
    "id": run_id,
    "startedAt": started_at,
    "finishedAt": int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000),
    "status": status,
    "windowMs": window_ms,
    "turns": turns,
    "findings": findings,
    "fixes": fixes,
    "summary": summary,
}
latest_path.write_text(json.dumps(report, indent=1) + "\n")

post(report)

print(f"{status.upper()} · {turns} turn(s) · {len(findings)} finding(s), {high} high · run {run_id}")
for finding in findings[:10]:
    print(f"  [{finding['severity']}] {finding['turn']} {finding['kind']}: {finding['title']}")
if fixes:
    for fix in fixes:
        print(f"  fixed: {fix}")

sys.exit(0 if status in ("ok", "fixed") else 2)
PY
