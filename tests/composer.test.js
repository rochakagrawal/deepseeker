import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/**
 * The real viewport functions, lifted out of the page and run against a fake
 * window and a fake composer.
 *
 * The fake measures like a browser: it answers `getBoundingClientRect()` from
 * whatever anchor the page wrote, in a chosen coordinate space. That is the
 * point of these tests — the same stylesheet is painted in different spaces on
 * different iOS versions, and the code's job is to land on the edge in all of
 * them without being told which one it is.
 *
 *   standard       fixed elements are placed in the viewport: top - height
 *   ios-scrolled   WebKit subtracts the document offset as well, which is the
 *                  log from the phone with the keyboard up (iOS 18.7)
 */
function loadViewport() {
  const start = pwa.indexOf("function isTyping() {");
  assert.ok(start > 0, "isTyping not found");
  const end = pwa.indexOf("// The call sites that only ever meant");
  assert.ok(end > start, "the viewport block moved");
  const source = pwa.slice(start, end);
  return ({
    innerHeight,
    visualHeight = innerHeight,
    scale = 1,
    typing = false,
    scroll = 0,
    space = "standard",
    composerHeight = 110,
    hidden = false,
  }) => {
    const values = new Map();
    const classes = new Map();
    const anchor = () => Number.parseInt(values.get("--vv-bottom") || "", 10);
    const wrap = {
      getBoundingClientRect: () => {
        const height = hidden ? 0 : composerHeight;
        const bottom = height
          ? anchor() - (space === "ios-scrolled" ? scroll : 0)
          : 0;
        return { top: bottom - height, bottom, height, width: 393 };
      },
    };
    const document = {
      documentElement: {
        style: {
          getPropertyValue: (name) => values.get(name) || "",
          setProperty: (name, value) => values.set(name, value),
        },
      },
      body: { classList: { toggle: (name, on) => classes.set(name, Boolean(on)) } },
      getElementById: (id) => (id === "composerWrap" ? wrap : null),
      // paintViewport asks whether a field has focus; drive it directly.
      activeElement: typing ? { tagName: "TEXTAREA" } : null,
    };
    const window = { innerHeight, visualViewport: { height: visualHeight, offsetTop: scroll, scale } };
    // eslint-disable-next-line no-new-func
    const api = new Function(
      "window",
      "document",
      "restoreComposerScroll",
      `${source}; return { paintViewport, viewportEdge, applyInset, state: () => insetApplied };`,
    )(window, document, () => {});
    api.paintViewport();
    return {
      anchor: anchor(),
      // Where the composer's bottom edge actually lands on screen.
      painted: wrap.getBoundingClientRect().bottom,
      bottom: values.get("--vv-bottom"),
      inset: values.get("--kb-inset"),
      lifted: classes.get("kb-open") === true,
      api,
    };
  };
}

const render = loadViewport();

test("the composer is not lifted when nothing is being typed into", () => {
  // A stale inset with the keyboard closed leaves the composer floating in the
  // middle of an answer.
  const state = render({ innerHeight: 844 });
  assert.equal(state.painted, 844);
  assert.equal(state.inset, "0px");
  assert.equal(state.lifted, false);
});

test("overlay keyboard: the composer sits exactly on the keyboard's edge", () => {
  // iOS up to 18.x does not shrink the layout viewport; the visual viewport
  // reports the uncovered area instead.
  const state = render({ innerHeight: 641, visualHeight: 208, typing: true });
  assert.equal(state.painted, 208, "the composer must land at 208, not 641");
  assert.equal(state.inset, "433px", "the content needs the covered height as padding");
  assert.equal(state.lifted, true);
});

test("resize keyboard: the scrolled coordinate space is corrected, not assumed", () => {
  // The phone's log on iOS 18.7: the layout viewport shrinks to 225 and the page
  // is scrolled 416 while WebKit paints fixed elements 416 higher than their
  // `top` says. That subtraction is what carried the field off the screen.
  const state = render({
    innerHeight: 225,
    visualHeight: 225,
    scroll: 416,
    space: "ios-scrolled",
    typing: true,
  });
  assert.equal(state.anchor, 225 + 416, "the measured error must be added back");
  assert.equal(state.painted, 225, "and the painted edge must be the visible bottom");
  assert.equal(state.inset, "0px", "the layout already shrank; extra padding would be empty scroll");
  assert.equal(state.lifted, true);
});

test("the daily-scroll case does not get a phantom offset", () => {
  // The guard against the first attempt at this fix: reading a long answer
  // scrolls the page with no keyboard at all, and no offset may be added there.
  for (const scroll of [0, 143, 641]) {
    const standard = render({ innerHeight: 641, scroll });
    assert.equal(standard.painted, 641, `standard space, scroll ${scroll}`);
    assert.equal(standard.anchor, 641, "a scrolled page needs no correction");
  }
});

test("every coordinate space lands on the same edge", () => {
  // Whatever WebKit does next, the measurement makes it irrelevant.
  const probes = [
    { innerHeight: 641, visualHeight: 641, scroll: 0 },
    { innerHeight: 641, visualHeight: 208, scroll: 433, typing: true },
    { innerHeight: 225, visualHeight: 225, scroll: 416, typing: true },
  ];
  for (const probe of probes) {
    for (const space of ["standard", "ios-scrolled"]) {
      const state = render({ ...probe, space });
      const expected = probe.visualHeight < probe.innerHeight - 90 ? probe.visualHeight : probe.innerHeight;
      assert.equal(state.painted, expected, `${space} space, ${JSON.stringify(probe)}`);
    }
  }
});

test("a toolbar is not mistaken for a keyboard", () => {
  // Safari's collapsing toolbar moves the visible area by less than a keyboard;
  // the composer stays on the bottom edge rather than at an in-between height.
  const state = render({ innerHeight: 844, visualHeight: 844 - 60 });
  assert.equal(state.painted, 844);
  assert.equal(state.inset, "0px");
  assert.equal(state.lifted, false);
});

test("an absurd reading cannot push the composer up the page", () => {
  const state = render({ innerHeight: 641, visualHeight: 10 });
  assert.equal(state.painted, 10);
  assert.equal(Number.parseInt(state.inset, 10), 641 - 10);
});

test("a zoomed page is not read as a giant keyboard", () => {
  // Safari page zoom shrinks the visual viewport exactly as a keyboard does.
  const state = render({ innerHeight: 784, visualHeight: 314, scale: 1.48 });
  // Visible height = 314 x 1.48 = 465; covered = 784 - 465 = 319.
  assert.equal(state.painted, 465);
  assert.equal(state.inset, "319px");
});

test("a rotated or taller viewport cannot overshoot the screen", () => {
  const state = render({ innerHeight: 500, visualHeight: 641 });
  assert.equal(state.painted, 500);
});

test("a composer that is not laid out is left alone", () => {
  // Hidden while the app list is showing: there is no painted edge to measure,
  // and reading one would anchor the composer to a phantom position.
  const state = render({ innerHeight: 641, visualHeight: 208, typing: true, hidden: true });
  assert.equal(state.bottom, "208px");
  assert.equal(state.inset, "433px");
});

test("no visualViewport support means the bottom edge, not a crash", () => {
  const values = new Map();
  const document = {
    documentElement: {
      style: {
        getPropertyValue: (name) => values.get(name) || "",
        setProperty: (name, value) => values.set(name, value),
      },
    },
    body: { classList: { toggle: () => {} } },
    getElementById: () => null,
    activeElement: null,
  };
  const start = pwa.indexOf("function isTyping() {");
  const end = pwa.indexOf("// The call sites that only ever meant");
  // eslint-disable-next-line no-new-func
  const api = new Function(
    "window",
    "document",
    "restoreComposerScroll",
    `${pwa.slice(start, end)}; return { paintViewport, viewportEdge };`,
  )({ innerHeight: 844 }, document, () => {});
  assert.equal(api.viewportEdge(), 844);
  api.paintViewport();
  assert.equal(values.get("--vv-bottom"), "844px");
});

test("the anchor is corrected from what was painted, not from a model", () => {
  // The structural claim: the painter measures its own result.
  const block = pwa.slice(pwa.indexOf("function paintAnchor("), pwa.indexOf("function paintViewport() {"));
  assert.match(block, /getBoundingClientRect\(\)/);
  assert.match(block, /const error = Math\.round\(edge - rect\.bottom\)/);
  assert.match(block, /set\(anchoredAt \+ error\)/);
});

test("the inset can still be written and cleared directly", () => {
  // Drives the real applyInset pair, starting from a stale value.
  const start = pwa.indexOf("let insetApplied = 0;");
  const end = pwa.indexOf("function paintViewport() {");
  assert.ok(start > 0 && end > start, "the inset writer moved");
  const source = pwa.slice(start, end);

  const values = new Map([["--kb-inset", "336px"]]);
  let restored = 0;
  const document = {
    documentElement: {
      style: {
        getPropertyValue: (name) => values.get(name) || "",
        setProperty: (name, value) => values.set(name, value),
      },
    },
  };
  // eslint-disable-next-line no-new-func
  const api = new Function(
    "document",
    "restoreComposerScroll",
    `${source}; return { applyInset, state: () => insetApplied };`,
  )(document, () => {
    restored += 1;
  });

  api.applyInset(300);
  assert.equal(values.get("--kb-inset"), "300px");
  assert.equal(restored, 0, "opening must not touch the scroll");

  api.applyInset(0);
  assert.equal(values.get("--kb-inset"), "0px");
  assert.equal(api.state(), 0);
  assert.equal(restored, 1, "closing should repair the scroll position");
});

test("opening a chat does not send anything by itself", () => {
  // flushQueue() in showChat() sent a message the user had queued earlier.
  const show = pwa.slice(pwa.indexOf("function showChat() {"), pwa.indexOf("window.addEventListener(\"popstate\""));
  assert.ok(!show.includes("flushQueue()"), "opening a chat can still flush the queue");
});

test("a typed question is kept if the page reloads", () => {
  // The edited word was lost because nothing outside the DOM remembered it.
  assert.match(pwa, /const draftKey = \(conversation\) => `ds\.draft\.\$\{conversation\?\.id \|\| "new"\}`/);
  assert.match(pwa, /inputEl\.addEventListener\("input", saveDraft\)/);
  assert.match(pwa, /restoreDraft\(\);/, "a chat open does not restore the draft");
  assert.match(pwa, /clearDraft\(\);\n\s*setError\(""\)/, "a sent message stays in the draft slot");
});

test("Send while busy: typed text queues, an empty field stops", () => {
  // Two failures are pinned here. Stopping while text was typed read as
  // "my message never went"; the fix for that made the button queue ALWAYS,
  // which left the page with no working stop at all — pressing the stop icon
  // queued, exactly what the phone showed on 16 Nov.
  const start = pwa.indexOf("async function send(explicitText, options = {}) {");
  const head = pwa.slice(start, start + 1200);
  assert.match(head, /const pending = String\(explicitText \?\? inputEl\.value \?\? ""\)\.trim\(\);/);
  assert.match(head, /if \(!pending\) \{\s*stopStreaming\(\);/, "an empty field on the stop icon must stop");
  assert.match(head, /queueMessage\(pending\)/, "typed text must queue, never stop");
  // The queue branch is checked before the stop branch can run again, so a
  // second press cannot queue the same message twice.
  assert.ok(head.indexOf("stopStreaming()") < head.indexOf("queueMessage(pending)"));
});

test("content padding follows the measured composer, not a guess", () => {
  // A hard-coded 172px reserve left a permanent band of dead white between
  // the last message and the composer.
  assert.match(pwa, /calc\(var\(--composer-h, 150px\) \+ var\(--kb-inset, 0px\)\)/);
  // The height is measured, so queue strips and chips cannot hide text either.
  assert.match(pwa, /new ResizeObserver\(/);
  assert.match(pwa, /\.observe\(composerWrapEl\)/);
  assert.match(pwa, /--composer-h", `\$\{height\}px/);
});

test("an empty status line takes no room between the tool row and the field", () => {
  // visibility:hidden kept the strip's 21px of layout while painting nothing.
  assert.doesNotMatch(pwa, /#attachStatus\.status-empty \{ visibility: hidden; \}/);
  assert.match(pwa, /#attachStatus\.status-empty \{ display: none; \}/);
});

test("light mode panels are not white-on-white", () => {
  // The composer box, pills and cards are --panel; at pure white they were
  // invisible surfaces on a white page.
  assert.doesNotMatch(pwa, /html\[data-theme="light"\][\s\S]{0,400}?--panel: #ffffff/);
  assert.match(pwa, /--panel: #f5f5f8;/);
});

test("the debug log can be copied as text", () => {
  // A screenshot of this panel is unreadable and always cropped; the log is
  // plain text and its transitions are the diagnostic.
  const debug = pwa.slice(pwa.indexOf("has(\"debug\")"));
  assert.match(debug, /navigator\.clipboard\.writeText\(text\)/);
  assert.match(debug, /document\.execCommand\("copy"\)/, "older WebKit needs a fallback");
  // The panel itself must not swallow taps on the page; the button is separate.
  assert.match(debug, /pointer-events:auto/);
  assert.match(debug, /panel\.textContent/);
  // And the log must name the build it came from.
  assert.match(debug, /fetch\("\/v1\/version"\)/);
});

test("the debug log records viewport transitions, not just taps", () => {
  const debug = pwa.slice(pwa.indexOf("has(\"debug\")"));
  assert.match(debug, /for \(const type of \["resize", "scroll"\]\)/);
  assert.match(debug, /vvH=/);
  assert.match(debug, /wrapBottom=/);
});
