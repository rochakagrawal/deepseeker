import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL("../webapp/src/components/messages/AssistantMessage.module.css", import.meta.url),
  "utf8",
);

// The retry menu was written with made-up tokens (`--ds-surface`, `--ds-border`,
// `--ds-accent`). Undefined custom properties fall back to their literal: the
// panel became white in dark mode while the labels stayed white, so the menu
// looked empty.
test("the retry menu uses the app's theme tokens", () => {
  const menu = css.slice(css.indexOf(".retryMenu {"), css.indexOf(".retryGroup {"));
  assert.match(menu, /var\(--dsw-specific-menu/);
  assert.match(menu, /color: var\(--dsw-alias-label-primary/);
  assert.doesNotMatch(menu, /var\(--ds-surface/);
  assert.doesNotMatch(menu, /var\(--ds-border/);

  const option = css.slice(css.indexOf(".retryOption {"), css.indexOf(".retryActions {"));
  assert.match(option, /var\(--dsw-alias-border-l2/);
  assert.match(option, /var\(--dsw-alias-brand-primary/);
  assert.doesNotMatch(option, /var\(--ds-accent/);
});

test("no stylesheet invents a --ds- surface token", () => {
  const files = [
    "../webapp/src/components/messages/AssistantMessage.module.css",
    "../webapp/src/components/messages/UserMessage.module.css",
    "../webapp/src/components/settings/Settings.module.css",
  ];
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /var\(--ds-(surface|border|accent)\b/, file);
  }
});
