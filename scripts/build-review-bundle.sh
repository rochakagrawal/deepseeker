#!/usr/bin/env bash
# One file to hand to a reviewer model: the architecture pack plus the newest
# turn diagnostics. Regenerate after exporting logs.
set -euo pipefail
cd "$(dirname "$0")/.."

{
  cat HANDOFF.md
  printf '\n\n---\n\n# Architecture pack\n\n'
  cat REVIEW.md
  printf '\n\n---\n\n# Appendix: turn diagnostics\n\n'
  cat logs/traces.md
} > REVIEW-BUNDLE.md

wc -c REVIEW-BUNDLE.md
