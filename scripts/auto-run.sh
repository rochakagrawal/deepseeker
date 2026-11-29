#!/usr/bin/env bash
# The 15-minute runner, started by launchd rather than by the app's timer.
#
#   ./scripts/auto-run.sh
#
# Why: the in-app automation scheduler stopped firing after a system sleep —
# the job stayed "active" with a next run in the past and nothing happened for
# thirteen hours. launchd survives sleep and wake, and runs a missed interval
# after the machine comes back.
#
# It does the cheap work first (detect and report) and only starts an agent when
# there is a finding to fix.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
mkdir -p diagnostics

LOCK="$PWD/diagnostics/auto-run.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "$(date '+%F %T') another run is active; skipping"
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

echo "$(date '+%F %T') auto-run start"

# Keep the tree current. A diverged tree is reported, never forced.
if ! git fetch origin --prune -q; then
  echo "$(date '+%F %T') fetch failed; running detection on the current tree"
elif ! git merge --ff-only origin/main -q; then
  echo "$(date '+%F %T') worktree diverged; not fixing"
  ./scripts/auto-diagnose.sh 15 --reuse --status issues \
    --summary "the worktree could not fast-forward origin/main" || true
  exit 0
fi

./scripts/auto-diagnose.sh 15
status=$?
echo "$(date '+%F %T') detection exit $status"

if [ "$status" -eq 2 ]; then
  echo "$(date '+%F %T') findings; starting the fixer"
  # --auto approves the shell/git steps a headless run cannot ask about.
  opencode run --auto --agent general "$(cat scripts/auto-fix-prompt.txt)"
  echo "$(date '+%F %T') fixer exit $?"
fi

echo "$(date '+%F %T') auto-run done"
