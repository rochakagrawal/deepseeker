import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("a desktop window resize is never mistaken for an on-screen keyboard", () => {
  const viewport = readFileSync(
    new URL("../webapp/src/app/viewport.ts", import.meta.url),
    "utf8",
  );
  // The panel shrinking to its floating size (or being dragged smaller) used to
  // dispatch ds:keyboard, and that handler scrolls the answer to the bottom.
  assert.match(viewport, /const touch = navigator\.maxTouchPoints > 0/);
  assert.match(viewport, /const keyboardOpen = touch && scale === 1 && height < fullHeight - 120/);
});

test("floating the panel hides the sidebar without overwriting the preference", () => {
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  // Initialised from the shell's injected flag, so a reload while floating keeps
  // the sidebar hidden, and follow ds:float afterwards.
  assert.match(app, /const \[floatSiderHidden, setFloatSiderHidden\] = useState\(\(\) =>/);
  assert.match(app, /__dsFloat/);
  assert.match(app, /window\.addEventListener\('ds:float', onFloat\)/);
  assert.match(app, /const siderCollapsed =/);
  assert.match(app, /floatSiderHidden\) &&/);
  assert.match(app, /!listSiderOpen &&/);
  assert.match(app, /!isMobile/);
  // The two shell events only touch the in-memory flag.
  assert.match(app, /const collapse = \(\) => \{\s*\n\s*setFloatSiderHidden\(true\)/);
  assert.match(app, /const expand = \(\) => setFloatSiderHidden\(false\)/);
  assert.doesNotMatch(app, /const collapse = \(\) => \{\s*\n\s*setSiderCollapsed\(true\)/);
});

test("focusing the composer does not yank a long answer to the bottom", () => {
  const list = readFileSync(
    new URL("../webapp/src/components/messages/MessageList.tsx", import.meta.url),
    "utf8",
  );
  // The shell focuses the composer on every panel open; only real typing should
  // move the reading position.
  assert.match(list, /detail\?\.typing\) return\s*\n\s*jumpToComposer\('typing'\)/);
  assert.doesNotMatch(list, /window\.addEventListener\('ds:compose', jumpToComposer\)/);
  assert.match(list, /logScroll\('jump-composer'/);
});

test("the quick-mode conversation list does not rewrite the sidebar preference", () => {
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  // Escape opens the list for keyboard selection; that is temporary, so the
  // sider is shown from the keys state, not by persisting "not collapsed".
  assert.match(app, /const listSiderOpen = useSiderKeys\(\(state\) => state\.active\)/);
  assert.match(app, /!listSiderOpen &&/);
  assert.doesNotMatch(app, /setSiderCollapsed\(false\)\s*\n\s*openSiderKeys/);
});
