import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/** Pull one function declaration out of the page's inline script. */
function extractFunction(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in pwa.html`);
  let depth = 0;
  let started = false;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (char === "{") {
      depth += 1;
      started = true;
    } else if (char === "}") {
      depth -= 1;
      if (started && depth === 0) return html.slice(start, index + 1);
    }
  }
  throw new Error(`${name} is not closed`);
}

function loadFunction(name, dependencies = {}) {
  const source = extractFunction(name);
  const names = Object.keys(dependencies);
  const values = names.map((key) => dependencies[key]);
  return new Function(...names, `${source}; return ${name};`)(...values);
}

test("sameChat compares by id, not by object identity", () => {
  const sameChat = loadFunction("sameChat");
  const a = { id: "conv-1", messages: [] };
  const copy = { id: "conv-1", messages: [] };
  assert.equal(sameChat(a, copy), true, "two objects with the same id are the same chat");
  assert.equal(sameChat(a, a), true);
  assert.equal(sameChat(a, { id: "conv-2" }), false);
  assert.equal(sameChat(null, a), false);
  assert.equal(sameChat({ localId: "l1" }, { localId: "l1" }), true);
});

test("insideHorizontalScroller ignores code blocks and sideways scrollers", () => {
  const body = { name: "body" };
  const insideHorizontalScroller = loadFunction("insideHorizontalScroller", {
    document: { body },
  });

  const plain = { closest: () => null, scrollWidth: 300, clientWidth: 300, parentElement: body };
  const pre = { closest: (selector) => (selector.includes("pre") ? {} : null), scrollWidth: 300, clientWidth: 300, parentElement: body };
  const wide = { closest: () => null, scrollWidth: 900, clientWidth: 300, parentElement: body };

  assert.equal(insideHorizontalScroller(plain), false);
  assert.equal(insideHorizontalScroller(pre), true);
  assert.equal(insideHorizontalScroller(wide), true);
});

test("the page still wires the behaviours the tests rely on", () => {
  // Message index for long-press editing.
  assert.match(html, /data-index="\$\{index\}"/);
  // The answer opens at its first line, not the bottom.
  assert.match(html, /scrollToMessageStart\(last\)/);
  // The step and clock live in the answer bubble.
  assert.match(html, /class="body thinking plain progress"/);
  // Attachments: twenty photos per message, not five, and the compression
  // steps down so twenty of them still fit in one request.
  assert.match(html, /if \(attachments\.length >= 20\)/);
  assert.match(html, /Attach at most 20 files\./);
  assert.match(html, /if \(dataUrl\.length > 900000\) dataUrl = attempt\(1024, 0\.76\);/);

  // The unread marker: a blue dot on a conversation that moved on since it was
  // last opened, an invisible twin so timestamps stay aligned.
  assert.match(html, /--unread:/);
  assert.match(html, /function markSeen\(/);
  assert.match(html, /function isUnread\(/);
  assert.match(html, /class="dot\$\{isUnread\(c\) \? "" : " idle"\}"/);
  // Opening a chat clears it, and a first sight of an old chat is not "unread".
  assert.match(html, /markSeen\(current\?\.id\);/);
  assert.match(html, /if \(!localStorage\.getItem\(seenKey\(conversation\.id\)\)\)/);
  // The swipe buttons stay unpainted at rest: behind the row's rounded corner
  // their edge bled through as two faint red arcs per row.
  assert.match(html, /\.swipe-actions \{[^}]*visibility: hidden;/);
  assert.match(html, /\.swipe\.open \.swipe-actions, \.swipe\.revealing \.swipe-actions \{ visibility: visible; \}/);

  // Sending shows the question and the waiting row, not the previous answer.
  assert.match(html, /function scrollToEnd\(\)/);
  assert.match(html, /renderMessages\(\{ scroll: false \}\);\s*\n\s*scrollToEnd\(\);/);
  // Uploading an attachment and finishing an answer must not move the page.
  assert.match(html, /if \(optimistic\) optimistic\.images = images;\s*\n\s*renderMessages\(\{ scroll: false \}\);/);
  // The request id travels with the send and the retry.
  assert.match(html, /requestId,/);
  assert.match(html, /reuseLast: true, requestId/);
  // Copying a message leaves the app's chrome behind.
  assert.match(html, /\.tool-used, \.msg-actions, \.code-copy, \.table-copy, \.provider-chip/);
  // Tables keep their table layout and scroll inside their own wrapper; a
  // display:block table let the first column collapse to one character.
  assert.doesNotMatch(html, /\.msg \.body table \{[^}]*display:\s*block/);
  assert.match(html, /\.msg \.body table \{[^}]*width:\s*max-content/);
  assert.match(html, /\.table-wrap \{[^}]*overflow-x:\s*auto/);
  // Generated files open in a sheet with an explicit way back, not a page
  // that strands the WebView.
  assert.match(html, /id="fileSheet"/);
  assert.match(html, /id="fileClose"/);
  assert.match(html, /savePendingFile/);
  // A conversation that finishes after Back must repaint the visible list.
  assert.match(html, /if \(view === "list"\) renderList\(\)/);
  // The visible Fast control is the same switch as Reasoning = Off.
  assert.match(html, /id="fastToggle"/);
  assert.match(html, /function toggleFastMode\(\)/);
  // The globe is per-chat, and its state travels with the request.
  assert.match(html, /id="searchToggle"/);
  assert.match(html, /forceSearch: forceSearchActive\(\)/);
  // The globe is its own square control. Reusing .search-pill (the 40px
  // conversation search field) collapsed it into a tall, off-centre oval.
  assert.match(html, /class="fast-pill globe-pill"/);
  assert.doesNotMatch(html, /class="fast-pill search-pill"/);
  // The globe is square and shares the Fast pill's height, so the two line up
  // as one row whatever that height is set to.
  const fastHeight = html.match(/\.fast-pill \{[^}]*height: (\d+)px/);
  const globeHeight = html.match(/\.globe-pill \{[^}]*height: (\d+)px/);
  const globeWidth = html.match(/\.globe-pill \{[^}]*width: (\d+)px/);
  assert.ok(fastHeight && globeHeight && globeWidth);
  assert.equal(globeHeight[1], fastHeight[1]);
  assert.equal(globeWidth[1], globeHeight[1]);
  // A pasted blob names itself by its opening words, both in the bubble and
  // on the file chip.
  assert.match(html, /function textSnippet\(text, limit = 90\)/);
  assert.match(html, /meta\.preview = textSnippet\(attachment\.text, 120\)/);
  assert.match(html, /class="msg-file-preview"/);
  // Action order under an answer: refresh, copy, bookmark. The glyphs are
  // drawn at 18px to sit with 16px body text.
  const actions = html.slice(html.indexOf('class="msg-actions"'), html.indexOf("</div>", html.indexOf('class="msg-actions"')));
  const order = ['class="regen"', 'class="copy"', 'class="save-memory"'].map((token) => actions.indexOf(token));
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /const REFRESH_ICON =\s*\n?\s*'<svg viewBox="0 0 24 24" width="18" height="18"/);
  // Two-finger horizontal scrolling must never navigate back; the wrapper owns
  // the three-finger gesture and browsers use their own page-swipe history.
  assert.doesNotMatch(html, /backSwipe/);
  assert.doesNotMatch(html, /Math\.abs\(event\.deltaY\) \* 1\.5/);
  // Composer toggles must not take the caret away, or the iOS keyboard would
  // close and reopen on every tap.
  assert.match(html, /function keepsKeyboardWhileTyping\(target\)/);
  assert.match(html, /target\.closest\("#modelPill"\)/);
  assert.match(html, /document\.addEventListener\("mousedown", holdComposerFocus, true\)/);
  // A trackpad swipe opens a conversation row in either direction, because
  // natural scrolling flips deltaX; only the opposite swipe closes it.
  assert.match(html, /wrapper\.dataset\.openDir = String\(direction\)/);
  assert.doesNotMatch(html, /if \(event\.deltaX > 6\)/);
  // Enter while a turn is running queues instead of stopping that turn.
  assert.match(html, /if \(busy\) queueMessage\(inputEl\.value\)/);
  assert.match(html, /id="queueStrip"/);
  assert.match(html, /const queued = takeQueued\(target\)/);
  // Status text lives above the composer in a reserved row, so showing it
  // cannot move the composer.
  const statusIndex = html.indexOf('id="attachStatus"');
  const composerBoxIndex = html.indexOf('<div class="box">');
  assert.ok(statusIndex >= 0 && composerBoxIndex >= 0 && statusIndex < composerBoxIndex);
  assert.match(html, /#attachStatus \{[^}]*min-height:/);
  assert.doesNotMatch(html, /status\.classList\.toggle\("hidden"/);
});

test("a killed Worker is explained, not reported as a bare 503", () => {
  const platformStopMessage = loadFunction("platformStopMessage");
  // Cloudflare's 1102 page is HTML, not our JSON: that is the case in the wild.
  const cf1102 =
    "<html><head><title>Worker exceeded resource limits | x.workers.dev | Cloudflare</title></head><body>Error 1102</body></html>";
  assert.match(platformStopMessage(503, cf1102), /1102/);
  assert.match(platformStopMessage(1102, ""), /memory/i);
  assert.match(platformStopMessage(502, ""), /restarting or overloaded/);
  assert.equal(platformStopMessage(400, '{"error":"Expected { message: string }"}'), "");
  // The whole message path goes through one helper, so an HTML error page is
  // never rendered as the banner text.
  const errorText = loadFunction("errorText", { platformStopMessage });
  assert.equal(errorText(400, '{"error":"Expected { message: string }"}'), "Expected { message: string }");
  assert.match(errorText(503, cf1102), /1102/);
  assert.match(errorText(502, "<html><body>bad gateway</body></html>"), /restarting or overloaded/);
  assert.equal(errorText(418, "plain words"), "plain words");
  assert.equal(errorText(500, "<html><body>oops</body></html>"), "Request failed (500)");
  // The page reads the body as text so an HTML error page can be recognised.
  assert.match(html, /throw new Error\(errorText\(response\.status, body\)\)/);
  // The conversation list pages until the server says it is whole.
  assert.match(html, /if \(!data\.hasMore \|\| batch\.length === 0 \|\| byId\.size === before\) break;/);
});

test("the floating jump bar is gone, not hidden", () => {
  // A fixed pill riding the right edge sat on top of the answer text on the
  // phone; the user asked for its removal more than once.
  assert.doesNotMatch(html, /id="jumpBar"/);
  assert.doesNotMatch(html, /class="jump/);
  assert.doesNotMatch(html, /jumpToAnswer|updateJumpBar|updateJumpArrows|jumpUp|jumpDown/);
});

test("the timing footer carries the stage breakdown, and copies still drop it", () => {
  // One number ("Answered in 30 s") could not say whether routing, gathering
  // or writing spent the time — so a slow turn was never diagnosable.
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /_Answered in \$\{seconds\} s\$\{stageNote/);
  // The copy exclusion strips everything between <em> tags, and the stage note
  // contains no markup, so it must keep matching the richer footer's shape.
  assert.ok(
    html.includes("<em>Answered in [^<]*<\\/em><\\/p>/g"),
    "the copy exclusion must still target the footer",
  );
  const footer = "Answered in 30 s · route 2 s · tools 11 s · write 17 s";
  assert.match(footer, /^Answered in [^<]*$/, "the exclusion's own pattern must cover the breakdown");
});
