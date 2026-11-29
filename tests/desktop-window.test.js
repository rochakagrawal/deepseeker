import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const swift = readFileSync(new URL("../desktop/Sources/main.swift", import.meta.url), "utf8");

// Restore Window Size brought back a 720-wide window in the top-right corner.
// 720 is below the app's 768 breakpoint, so the "large" window was its phone
// layout — drawer, no left sidebar. And every resize while float was off
// overwrote the remembered frame with the compact one.
test("restore window size returns a centred desktop frame", () => {
  assert.match(swift, /visible\.midX - width \/ 2/);
  assert.match(swift, /visible\.midY - height \/ 2/);
  assert.match(swift, /let width = min\(max\(visible\.width \* 0\.78, 960\), 1180\)/);
  // Below the breakpoint is the phone layout, not the remembered frame.
  assert.match(swift, /guard panel\.frame\.width >= 768 else \{ return \}/);
  assert.match(swift, /frame\.width >= 768/);
});
