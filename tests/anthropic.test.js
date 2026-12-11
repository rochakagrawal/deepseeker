import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
const index = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const profiles = readFileSync(new URL("../src/profiles.js", import.meta.url), "utf8");
const client = readFileSync(new URL("../webapp/src/services/api/client.ts", import.meta.url), "utf8");
const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
const rspack = readFileSync(new URL("../webapp/rspack.config.ts", import.meta.url), "utf8");
const dsSync = readFileSync(new URL("../webapp/src/services/chat/dsSync.ts", import.meta.url), "utf8");
const webappHtml = readFileSync(new URL("../webapp/src/index.html", import.meta.url), "utf8");

/**
 * The chat-demo app port (17 Nov 2026): the chat-demo front end at /app speaks
 * an Anthropic-compatible Messages API against the SAME legacy turn engine, so
 * the personality, the router, the budgets and the D1 persistence never fork.
 * Decisions locked with the user: Search toggle = the globe (forceSearch), Deep
 * Think off -> quick / on -> medium, the server's system prompt is never
 * overridden, and the conversation id travels in x-ds-conversation.
 */
test("the bridge routes through the durable turn room, never a bare streamChat", () => {
  // A turn must outlive the HTTP request that started it; only runTurnInRoom
  // gives it the DO lifetime the legacy path relies on.
  assert.match(bridge, /await h\.runTurnInRoom\(legacyRequest, env, owner\)/);
  assert.doesNotMatch(bridge, /h\.streamChat/);
});

test("the bridge never lets the client override the personality", () => {
  // body.system is deliberately ignored; the server owns the system prompt.
  assert.match(bridge, /body\.system is deliberately ignored/);
  assert.doesNotMatch(bridge, /legacyBody\.system/);
  // latest_reminder role messages are dropped from the linear history.
  assert.match(bridge, /role === "latest_reminder"\) continue/);
});

test("the toggle decisions are wired exactly as agreed", () => {
  // The bridge only decides Fast (none). The chip's position travels as
  // reasoning_mode and the engine maps it to per-round effort + budget.
  assert.match(bridge, /reasoningEffort: body\.fast_mode === true \? "none" : ""/);
  assert.match(bridge, /reasoningMode:\s*\n?\s*\["auto", "low", "high", "max"\]\.includes\(body\.reasoning_mode\)/);
  // Search = the globe: ON forces a web_search first call; the router still
  // decides freely when it is off (no keyword gates anywhere).
  assert.match(
    bridge,
    /forceSearch: Array\.isArray\(body\.tools\) && body\.tools\.some\(\(tool\) => tool\?\.type === "deepseek_web_search"\)/,
  );
  assert.match(bridge, /tools:\s*\n\s*body\.tool_groups && typeof body\.tool_groups === "object"/);
  assert.match(bridge, /\? \{ web: true, code: true, image: true, gmail: true, calendar: true \}/);
  assert.match(bridge, /: \{ web: true, code: true, image: true \}/);
  // REGRESSION PIN (17 Nov): the field was once named "groups", which the
  // engine ignores — tools were then offered ONLY when the globe was on.
  assert.doesNotMatch(bridge, /legacyBody\.groups/);
  // Gmail and calendar ride along for the master key (the engine's admin
  // gate still strips them for PIN profiles).
  assert.match(bridge, /owner === ""/);
  assert.match(bridge, /gmail: true, calendar: true/);
});

test("fast mode: the composer chip, the persisted setting and the request flag", () => {
  assert.match(rspack, /__APP_VERSION__/);
  // Composer has a third Fast toggle beside DeepThink and Search.
  const chatInput = readFileSync(new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url), "utf8");
  assert.match(chatInput, /IconFlashOutline14/);
  assert.match(chatInput, /setFast\(!fast\)/);
  // Persisted per device, carried on the message and sent as fast_mode.
  assert.match(settings, /fast: 'chat-demo:fast'/);
  assert.match(settings, /export const setFast/);
  assert.match(store, /const \{ thinking, search, fast, reference, provider \} = useSettings\.getState\(\)/);
  assert.match(store, /initial\.fast \? \{ fast_mode: true \} : \{\}/);
  assert.match(readFileSync(new URL("../webapp/src/services/api/types.ts", import.meta.url), "utf8"), /fast_mode\?: boolean/);
});

test("continue after stop: the stopped reply comes back as the legacy marker (25 Nov)", () => {
  // A trailing assistant message is the /app Continue button: the streamed text
  // is sent back as a user message ending in the legacy "_(stopped)_" marker,
  // the stored thread is overridden with everything before it, and the file
  // path that only applies to a fresh question is skipped.
  assert.match(bridge, /const continueMode = lastMessage\?\.role === "assistant"/);
  assert.match(bridge, /questionIndex === -1 && !continueMode/);
  assert.match(bridge, /continueMode\s*\n\s*\?\s*`\$\{messageText\(lastMessage\.content\)\.trim\(\)\}\\n\\n_\(stopped\)_`/);
  assert.match(bridge, /continueMode \? \[\] : messageFiles\(questionMessage\.content\)/);
  assert.match(bridge, /continueMode \? body\.messages\.slice\(0, -1\) : body\.messages\.slice\(0, questionIndex\)/);
});

test("include past conversations is a settings toggle the store and bridge carry (25 Nov)", () => {
  // The engine honours referenceHistory: true (index.js referencesContext);
  // fast mode never reads other conversations, a rule the bridge keeps intact.
  assert.match(readFileSync(new URL("../webapp/src/services/api/types.ts", import.meta.url), "utf8"), /reference_history\?: boolean/);
  assert.match(settings, /reference: 'chat-demo:reference'/);
  assert.match(settings, /export const setReference/);
  assert.match(store, /initial\.reference \? \{ reference_history: true \} : \{\}/);
  assert.match(store, /reference: previous\.reference \?\? reference/);
  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /setReference\(!reference\)/);
  assert.match(bridge, /body\.reference_history === true \? \{ referenceHistory: true \} : \{\}/);
});

test("the follow-up queue with answer-now escalation (25 Nov)", () => {
  // Legacy ds.queue.v1: text typed while a reply streams is queued, auto-sent
  // when the reply settles, and each row can jump the line — abort the current
  // stream and send immediately.
  const queue = readFileSync(new URL("../webapp/src/services/chat/dsQueue.ts", import.meta.url), "utf8");
  assert.match(queue, /ds\.queue\.v1/);
  assert.match(queue, /sendNow/);
  assert.match(queue, /stopReply\(sessionId\)/);
  assert.match(queue, /useChatStore\.subscribe/);
  const chatInput = readFileSync(new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url), "utf8");
  assert.match(chatInput, /useDsQueue\.getState\(\)\.enqueue\(sessionId/);
  assert.match(chatInput, /answerNow/);
  assert.match(store, /initial\.reference/); // store still wires the settings through
});

test("watches surface in /app and created watches deliver back to it (25 Nov)", () => {
  // The strip lists active watches for the session, can stop one, and polls
  // the delivered-once events feed with the web platform tag.
  const strip = readFileSync(new URL("../webapp/src/components/session/WatchStrip.tsx", import.meta.url), "utf8");
  assert.match(strip, /\/v1\/watches/);
  assert.match(strip, /method: 'DELETE'/);
  assert.match(strip, /\/v1\/watch\/events\?platform=web/);
  assert.match(strip, /setInterval\(pollEvents, 120_000\)/);
  // Watches created from /app carry platform "web" so they do not compete
  // with the Mac panel's feed (which matches platform '' broadcasts).
  assert.match(bridge, /platform: "web"/);
});

test("settings: profiles & PINs, admin hint, lock button, exact provider label (25 Nov)", () => {
  // Admin-only profiles manager ported from the legacy panel; the Worker side
  // (list/create/reset/remove) already exists in handleProfiles.
  const panel = readFileSync(new URL("../webapp/src/components/settings/ProfilesPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /\/v1\/profiles/);
  assert.match(panel, /\/pin`/);
  assert.match(panel, /method: 'DELETE'/);
  assert.match(panel, /self\?\.admin/);
  // Admin key hint + lock-to-gate button.
  const keyField = readFileSync(new URL("../webapp/src/components/settings/ApiKeyField.tsx", import.meta.url), "utf8");
  assert.match(keyField, /adminKeyHint/);
  assert.match(keyField, /ds\.session/);
  assert.match(keyField, /lockProfile/);
  // The footer names the provider that actually wrote the answer, so a
  // mid-turn fallback is labelled truthfully.
  assert.match(index, /const answerProvider = answer\.provider \|\| provider/);
  // A slow router must not tax the answer: 3.5 s then Groq takes over.
  assert.match(index, /AbortSignal\.timeout\(3500\)/);
});

test("one footer per answer (25 Nov, second round)", () => {
  // A continuation of a stopped reply extends an answer that already carries
  // its footer; the engine never appends a second one, and a text that ends
  // with a footer is never footed twice.
  assert.match(index, /const alreadyFooted = \/_Answered in \[\^_\]\*_\\s\*\$\//);
  assert.match(index, /const isContinuation = String\(turn\.body\?\.message \|\| ""\)\.trimEnd\(\)\.endsWith\("_\(stopped\)_"\)/);
  assert.match(index, /if \(closingNotes && !alreadyFooted && !isContinuation\)/);
});

test("the model-written chat title reaches /app even though it is written after done (25 Nov)", () => {
  // done no longer ends the client stream: the title round runs after done on
  // the engine, so its title event goes out as a second end_turn delta and
  // message_stop waits for the real end of the stream.
  assert.match(bridge, /No message_stop yet/);
  const doneCase = bridge.slice(bridge.indexOf('case "done"'), bridge.indexOf('case "error"'));
  assert.doesNotMatch(doneCase, /push\(\{ type: "message_stop" \}\)/);
  // Scope the slice from the title branch itself: an earlier `default:` (in a
  // helper switch) used to cut it to nothing.
  const titleStart = bridge.indexOf('case "title"');
  const titleCase = bridge.slice(titleStart, bridge.indexOf("default:", titleStart));
  assert.match(titleCase, /stop_reason: "end_turn", title \}/);
});

test("web push parity: /app registers the shared service worker with platform web (25 Nov)", () => {
  const push = readFileSync(new URL("../webapp/src/services/push.ts", import.meta.url), "utf8");
  assert.match(push, /navigator\.serviceWorker\.register\('\/sw\.js'\)/);
  assert.match(push, /\/v1\/push\/subscribe/);
  assert.match(push, /platform: 'web'/);
  assert.match(push, /Notification\.requestPermission/);
  // Boot registers the worker silently; the Settings row asks for permission.
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /registerServiceWorker/);
  const row = readFileSync(new URL("../webapp/src/components/settings/NotificationsSetting.tsx", import.meta.url), "utf8");
  assert.match(row, /enablePush/);
  assert.match(row, /disablePush/);
  // Notification clicks from web subscribers open /app/, not the old shell.
  assert.match(readFileSync(new URL("../src/push.js", import.meta.url), "utf8"), /platform === "web" \? \{ \.\.\.payload, url: "\/app\/" \}/);
});

test("generated images render inline like the old app (25 Nov)", () => {
  const link = readFileSync(new URL("../webapp/src/components/markdown/Link.tsx", import.meta.url), "utf8");
  assert.match(link, /<img src=\{url\}/);
  assert.match(link, /loading="lazy"/);
});

test("settings copy reads right when already signed in (25 Nov)", () => {
  // The section header is "Sync Key" once a key exists; the unlock wording is
  // only for the empty state.
  const keyField = readFileSync(new URL("../webapp/src/components/settings/ApiKeyField.tsx", import.meta.url), "utf8");
  assert.match(keyField, /apiKey && !editing \? t\('syncKeyTitle'\) : t\('apiKeyStart'\)/);
});

test("speech recognition speaks the same protocol as the old app (25 Nov)", () => {
  // /app posts the raw recording to /v1/transcribe — the endpoint the Worker
  // actually serves — with the x-audio-language header; the old multipart
  // /v1/tools/asr call does not exist on this Worker and always failed.
  const speech = readFileSync(new URL("../webapp/src/services/api/speech.ts", import.meta.url), "utf8");
  assert.match(speech, /\/v1\/transcribe/);
  assert.match(speech, /x-audio-language/);
  assert.match(speech, /ds\.voiceLang/);
  // The recorder's WAV goes through as the body, not as multipart form fields.
  assert.doesNotMatch(speech, /FormData\(\)/);
  // Language picker: legacy list, shared preference key, Groq/Sarvam wording.
  const picker = readFileSync(new URL("../webapp/src/components/settings/VoiceLanguageSetting.tsx", import.meta.url), "utf8");
  assert.match(picker, /Detect automatically/);
  assert.match(picker, /'hi', 'Hindi'/);
  assert.match(picker, /ds\.voiceLang/);
  // The engine side is unchanged: Groq Whisper first, Sarvam for Indic picks,
  // and the route the client now hits exists.
  assert.match(index, /url\.pathname === "\/v1\/transcribe" && request\.method === "POST"\) return transcribe\(request, env\)/);
  assert.match(index, /INDIC_LANGUAGES\.has\(language\)/);
});

test("read-aloud runs on Sarvam Bulbul on the Worker (18 Nov)", () => {
  // /v1/tools/tts now exists: text in, headerless 24 kHz PCM out. The demo
  // protocol the client already speaks is implemented server-side.
  assert.match(index, /url\.pathname === "\/v1\/tools\/tts" && request\.method === "POST"\) return synthesizeSpeech\(request, env\)/);
  assert.match(index, /https:\/\/api\.sarvam\.ai\/text-to-speech/);
  assert.match(index, /api-subscription-key/);
  assert.match(index, /model: "bulbul:v4-flash"/);
  assert.match(index, /speech_sample_rate: TTS_SAMPLE_RATE/);
  assert.match(index, /const TTS_SAMPLE_RATE = 24000/);
  // Voices: professional narration-grade personas that handle both English
  // and Hindi (v4-flash catalog).
  assert.match(index, /const TTS_VOICES = \{ stella: "simran_enhi_companion", tide: "shubh_enhi_companion" \}/);
  // Language detection (Sarvam requires a BCP-47 code) and WAV-header strip.
  assert.match(index, /function speechLanguageFor\(text\)/);
  assert.match(index, /"hi-IN"/);
  assert.match(index, /function pcmFromWav\(bytes\)/);
  assert.match(index, /id === "data"/);
  // The timing footer and code blocks never reach the speaker.
  assert.match(index, /_Answered in \[\^_\\n\]\*_\/g/);
  assert.match(index, /\(code omitted\)/);
  // Long answers are split at sentence boundaries within Sarvam's limit.
  assert.match(index, /const TTS_PIECE_LIMIT = 2400/);
  // The client contract is unchanged (demo protocol kept).
  assert.match(readFileSync(new URL("../webapp/src/services/api/speech.ts", import.meta.url), "utf8"), /\/v1\/tools\/tts/);
});

test("share button with a working /app deep link (18 Nov)", () => {
  // The three-dot menu shares a link that opens this conversation in /app;
  // /app reads ?chat= at boot and selects the synced session. Share copies the
  // link instead of opening the system share sheet, whose floating panel
  // appeared detached from the menu on desktop.
  const item = readFileSync(new URL("../webapp/src/components/sider/SessionItem.tsx", import.meta.url), "utf8");
  assert.match(item, /sessionItemMenuShareOption/);
  assert.match(item, /\/app\/\?chat=/);
  assert.doesNotMatch(item, /navigator\.share/);
  // Copying goes through the shared helper: native clipboard in the panel,
  // Clipboard API (then execCommand) in a browser.
  assert.match(item, /copyText\(url\)/);
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /URLSearchParams\(window\.location\.search\)\.get\('chat'\)/);
  assert.match(app, /selectSession\(wanted\)/);
});

test("a new reply never drags the reader away from their position (18 Nov)", () => {
  // The layout effect used to force-stick on every new message; now a session
  // switch lands on the latest, but a new message in the same conversation
  // only follows when the reader is already at the bottom.
  const list = readFileSync(new URL("../webapp/src/components/messages/MessageList.tsx", import.meta.url), "utf8");
  assert.match(list, /const switched = previousSessionRef\.current !== session\.id/);
  // One-shot positioning on a new message: put the new QUESTION at the top of
  // the viewport (ChatGPT-style) so the answer grows below it and is read from
  // its start; nothing chases the answer's end.
  assert.match(list, /return top - 12/);
  assert.match(list, /const target = Math\.min\(Math\.max\(0, raw\), max\)/);
  assert.match(list, /stickyRef\.current = false\s*\n\s*measureArrows\(\)/);
  // Never auto-scroll while a reply streams or while the user is typing.
  assert.match(list, /if \(streaming\) \{\s*\n\s*return\s*\n\s*\}/);
  assert.match(list, /document\.activeElement\.matches\('textarea, input'\)/);
  // Follow mode is never re-armed by layout scroll events during streaming —
  // that was what yanked the view to the sources when the answer finished.
  assert.match(list, /if \(nearBottom && !streamingRef\.current\)/);
  // A new conversation's FIRST message used to skip positioning entirely: the
  // session-switch branch called the streaming-guarded scrollToBottom, which
  // refused while the reply was starting. It now positions directly and logs.
  assert.match(list, /logScroll\('session-switch', scrollMetrics\(first/);
  assert.match(list, /first\.scrollTop = first\.scrollHeight/);
  // A pasted document can make ONE question taller than the viewport. Anchoring
  // its top then leaves the answer thousands of pixels below the fold (the
  // 19 Nov report: anchorTop 0, height 7866, answer never on screen), so a tall
  // question is anchored by its END, leaving room below for the streaming reply.
  assert.match(list, /if \(lastQuestion\.offsetHeight > view \* 0\.6\)/);
  assert.match(list, /return top \+ lastQuestion\.offsetHeight - Math\.round\(view \* 0\.35\)/);
  // When the reply settles, the view rests at the START of that answer rather
  // than re-anchoring the (still offsetTop 0) question — but never if the
  // answer is already on screen or the reader scrolled away mid-stream.
  assert.match(list, /const settled = !streamingRef\.current \? answers\.at\(-1\) : undefined/);
  // A partially visible answer no longer blocks the final positioning: on
  // desktop the view now always moves to the start of the finished reply,
  // unless the reader scrolled away.
  assert.match(list, /const toAnswer = answerTop !== null && !userScrolledRef\.current/);
  assert.match(list, /anchor: toAnswer \? 'answer' : 'question'/);
  assert.match(list, /Date\.now\(\) - programmaticScrollRef\.current > 120/);
  // The ▲/▼ arrows move QUESTION to QUESTION (their answers stay visible).
  assert.match(list, /querySelectorAll<HTMLElement>\('\[data-message-role="user"\]'\)/);
  assert.match(list, /node\.offsetTop > el\.scrollTop \+ 8/);
  assert.match(readFileSync(new URL("../webapp/src/components/messages/UserMessage.tsx", import.meta.url), "utf8"), /data-message-role="user"/);
  // The scroll diagnostic log: persistent, geometry per event, copyable in
  // Settings → Data for reading what actually happened.
  const scrollDebug = readFileSync(new URL("../webapp/src/services/scrollDebug.ts", import.meta.url), "utf8");
  assert.match(scrollDebug, /export const logScroll/);
  assert.match(scrollDebug, /ds\.scrolllog/);
  assert.match(scrollDebug, /window as \{ __dsScrollLog/);
  const settingsDialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(settingsDialog, /ScrollLogRow/);
  assert.match(settingsDialog, /copyScrollLog\(\)/);
  assert.match(scrollDebug, /export const copyScrollLog/);
  // The panel's WKWebView blocks navigator.clipboard: the copy routes
  // through the native clipboard bridge there.
  assert.match(scrollDebug, /type: 'copy'/);
  // Master PIN: an admin-set digest (no plaintext anywhere) that unlocks the
  // master identity on any device; a master session maps to Admin.
  const profilesSrc = readFileSync(new URL("../src/profiles.js", import.meta.url), "utf8");
  assert.match(profilesSrc, /MASTER_PIN_KEY = "master_pin_hash"/);
  assert.match(profilesSrc, /master\.value === digest/);
  assert.match(profilesSrc, /issueSession\(env, MASTER_SESSION_ID\)/);
  assert.match(profilesSrc, /profileId === "master"\) return \{ ownerId: "", admin: true \}/);
  assert.match(profilesSrc, /url\.pathname === "\/v1\/profiles\/master-pin" && request\.method === "POST"/);
  // The ▼ affordance follows content growth so "back to latest" stays reachable.
  // The observer now has a keyboard branch before measureArrows (mobile: while
  // the keyboard is open, stick to the bottom so the reply is not hidden behind
  // it), so the window is wider than the original 200 characters.
  assert.match(list, /new ResizeObserver\(\(\) => \{[\s\S]{0,600}measureArrows\(\)/);
  assert.match(list, /document\.body\.classList\.contains\('keyboard-open'\)/);
  // V1's blue update dot: sync marks a conversation you are not viewing, and
  // opening it clears the mark.
  const unseen = readFileSync(new URL("../webapp/src/services/chat/unseen.ts", import.meta.url), "utf8");
  assert.match(unseen, /export const useUnseen/);
  assert.match(readFileSync(new URL("../webapp/src/services/chat/dsSync.ts", import.meta.url), "utf8"), /useUnseen\.getState\(\)\.mark/);
  assert.match(store, /useUnseen\.getState\(\)\.clear\(id\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/sider/SessionItem.tsx", import.meta.url), "utf8"), /unseenDot/);
  // The "AI-generated" disclaimer is gone from the chat window and welcome.
  const sessionView = readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(sessionView, /contentCaveat/);
  const welcome = readFileSync(new URL("../webapp/src/components/session/Welcome.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(welcome, /contentCaveat/);
});

test("the /app tab wears the same favicon as the old app (18 Nov)", () => {
  assert.match(webappHtml, /rel="icon" href="\/icon\.svg\?v=orange"/);
  assert.match(webappHtml, /rel="icon" href="\/icon-192\.png\?v=orange"/);
  assert.match(webappHtml, /rel="apple-touch-icon" href="\/icon-180\.png\?v=orange"/);
  // The favicon gradient is the same orange the brand text reads.
  const routes = readFileSync(new URL("../src/routes.js", import.meta.url), "utf8");
  assert.match(routes, /stop-color="#f97316"/);
  assert.match(routes, /stop-color="#fdba74"/);
  assert.doesNotMatch(routes, /#ff5c5c/);
});

test("answer provider: OpenCode Go default, DeepSeek direct switch (18 Nov)", () => {
  // The choice is a settings row; the engine already honours body.provider.
  assert.match(settings, /provider: 'chat-demo:provider'/);
  assert.match(settings, /export const setProvider/);
  assert.match(store, /initial\.provider === 'deepseek' \? \{ provider: 'deepseek' as const \} : \{\}/);
  assert.match(store, /provider: previous\.provider \?\? provider/);
  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /settingsProviderOpenCode/);
  assert.match(dialog, /settingsProviderDeepSeek/);
  // The bridge maps the choice onto the engine's provider field; the engine
  // keeps its router, its tools and its DeepSeek fallback for the default.
  assert.match(bridge, /body\.provider === "deepseek" \? \{ provider: "deepseek" \} : \{\}/);
  assert.match(index, /body\.provider === "deepseek" \|\| body\.provider === "opencode-go" \? body\.provider : defaultProvider\(env\)/);
});

test("direct mode: DeepSeek's own API does the search and the thinking (18 Nov)", () => {
  // You were right: DeepSeek's Anthropic-compatible Messages API runs web
  // search server-side (web_search_20250305 -> server_tool_use blocks +
  // citations) and thinks natively. In Direct mode the bridge no longer
  // funnels the globe through our Brave/Tavily stack.
  assert.match(
    readFileSync(new URL("../src/provider.js", import.meta.url), "utf8"),
    /api\.deepseek\.com\/anthropic/,
  );
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /streamMessagesOnce/);
  assert.match(provider, /"web_search_20250305", name: "web_search", max_uses: 4/);
  assert.match(provider, /directMessagesPayload/);
  assert.match(provider, /deepSearch === true \|\| \(reasoningEffort && reasoningEffort !== "none" && reasoningEffort !== "auto"\)/);
  // Deep Think in Direct mode is DeepSeek's deep thinking search.
  assert.match(provider, /deepseek_web_search/);
  assert.match(provider, /web_search_result_location/);
  assert.match(provider, /onSearch\?\.\(lastServerQuery, results\)/);
  assert.match(provider, /call\.nativeSearch === true && call\.provider === "deepseek"/);
  // A failed native call answers without it rather than erroring.
  assert.match(provider, /deepseek native search failed, answering without it/);
  // The engine skips its tool loop for a native turn and streams the write
  // round with the search nudge instead of the no-tools instruction.
  assert.match(index, /nativeSearch: turn\.provider === "deepseek" && turn\.forceSearch === true && turn\.fastRequested !== true/);
  assert.match(index, /if \(!turn\.useTools \|\| turn\.nativeSearch\) \{/);
  assert.match(index, /nativeSearch: turn\.nativeSearch &&[\s\S]{0,400}onSearch: \(query, results\)/);
  assert.match(index, /onSearch: \(query, results\) =>/);
  assert.match(index, /Use the provider's web search first/);
  assert.doesNotMatch(index, /nativeSearch\s*\n\s*\?\s*`\$\{toolSystem\}/);
  // The tool-activity frames keep their parser shape: numbered, titled, linked.
  assert.match(index, /deps\.searchResultFrames\(io\.send, "web_search", \{ query \}, content\)/);
});

test("gmail is routable and the plugins have settings toggles (18 Nov, third round)", () => {  // THE EMAIL BUG, fixed at the root: Gmail and Calendar were missing from the
  // router entirely — "my important emails" routed to none, the tool loop's
  // allowed-set never included gmail_search, and the model truthfully said it
  // had no mail access. The v0.2.9 group fix was necessary but not sufficient.
  // Intent and policy now carry the mail decision, not a tool list in the
  // router prompt: the classifier recognises it, the policy maps it.
  const intentSources = readFileSync(new URL("../src/lib/intent.js", import.meta.url), "utf8");
  const policySources = readFileSync(new URL("../src/lib/policy.js", import.meta.url), "utf8");
  assert.match(intentSources, /inbox\|e-\?mails\?\|mail\|gmail/);
  assert.match(policySources, /proposed === "gmail"/);
  assert.match(policySources, /tool: "gmail_search"/);
  // The capability registry is now the one place a toolkit is described.
  const capabilities = readFileSync(new URL("../src/lib/capabilities.js", import.meta.url), "utf8");
  assert.match(capabilities, /gmail_search: \{ group: "gmail", tools: \["gmail_search", "gmail_read"\]/);
  assert.match(
    capabilities,
    /calendar_list_events: \{ group: "calendar", tools: \["calendar_list_events", "calendar_free_slots"\]/,
  );
  // The toggles ride in per request; the engine still strips mail groups from
  // PIN profiles.
  assert.match(readFileSync(new URL("../webapp/src/services/api/types.ts", import.meta.url), "utf8"), /tool_groups\?: \{/);
  assert.match(settings, /chat-demo:tool-groups/);
  assert.match(settings, /export const setToolGroup/);
  assert.match(store, /tool_groups: useSettings\.getState\(\)\.toolGroups/);
  const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(bridge, /body\.tool_groups && typeof body\.tool_groups === "object"/);
  assert.match(bridge, /gmail: body\.tool_groups\.gmail === true/);
  const panel = readFileSync(new URL("../webapp/src/components/settings/ToolsPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /toolGroupGmail/);
  assert.match(panel, /toolGroupImage/);
  assert.match(panel, /setToolGroup\(key, !toolGroups\[key\]\)/);
});

test("every profile gets the full non-mail toolset, like the owner (18 Nov)", () => {
  // The gate used to read `admin && ...`, so a PIN profile only ever had
  // function tools while the Search toggle was on; documents, image
  // generation and model-initiated searches were owner-only. Now the
  // profile's own groups decide, and the engine still strips the mail
  // groups for them.
  assert.match(index, /let groups = !fastRequested && toolsAvailable\(env\) \? selectedGroups\(body\.tools\) : null;/);
  assert.match(index, /if \(groups && !admin\) \{/);
  assert.match(index, /gmail: false, calendar: false/);
  assert.match(index, /documents, code, images and web belong to/);
});

test("document preview, ⌘K finder and the browser floating window (18 Nov)", () => {  // Created-document links open a preview instead of navigating away:
  // PDF inline, Office through Microsoft's viewer (the legacy service),
  // text read into the sheet.
  const state = readFileSync(new URL("../webapp/src/components/messages/filePreviewState.ts", import.meta.url), "utf8");
  assert.match(state, /\.\(pdf\|docx\?\|pptx\?\|xlsx\?\|txt\|md\|csv\|json\|log\|html\?\)/);
  assert.match(state, /useFilePreview/);
  const link = readFileSync(new URL("../webapp/src/components/markdown/Link.tsx", import.meta.url), "utf8");
  assert.match(link, /isPreviewableDocument/);
  assert.match(link, /useFilePreview\.getState\(\)\.open/);
  const preview = readFileSync(new URL("../webapp/src/components/messages/FilePreview.tsx", import.meta.url), "utf8");
  assert.match(preview, /view\.officeapps\.live\.com\/op\/embed\.aspx/);
  assert.match(preview, /extension === 'pdf'/);
  // ⌘K opens the conversation finder; Esc closes it.
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /meta && code === 'KeyK'/);
  assert.match(app, /useConversationFinder\.getState\(\)\.show\(\)/);
  assert.match(app, /<ConversationFinder \/>/);
  assert.match(app, /<FilePreview \/>/);
  // Browser floating window: Document PiP with the quick-mode /app inside,
  // toggled from Ctrl+P and the sider pin.
  const native = readFileSync(new URL("../webapp/src/services/native.ts", import.meta.url), "utf8");
  assert.match(native, /documentPictureInPicture/);
  assert.match(native, /export const togglePipWindow/);
  assert.match(native, /\/app\/\?\$\{params\.toString\(\)\}/);
  assert.match(app, /code === 'KeyP'/);
  assert.match(app, /meta && code === 'KeyN'/);
});

test("the panel can be dragged by its header again (18 Nov)", () => {
  // The bridge message existed but no page element ever sent it, and the
  // shell read a stale NSApp.currentEvent. The headers now arm the drag and
  // the shell performs it from the real captured mouse event.
  assert.match(readFileSync(new URL("../webapp/src/components/session/MobileHeader.tsx", import.meta.url), "utf8"), /requestNativeDrag\(\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8"), /requestNativeDrag\(\)/);
});

test("the turn runner never references an out-of-scope tool argument (18 Nov)", () => {
  // "args is not defined": the results loop destructures {call,name,content}
  // from the entry, so a bare `args` there throws the moment any
  // model-initiated tool finishes — the email turn's gmail_read, a forced
  // web_search, anything. The router path's own call is fine.
  assert.match(index, /if \(entry\.run\) deps\.searchResultFrames\(io\.send, name, entry\.args, content\);/);
  // The old call passed a bare `args` from a finished scope and crashed the
  // turn with "args is not defined"; only the function's own signature may
  // still spell it that way.
  assert.doesNotMatch(index, /searchResultFrames\(send, name, args, content\);/);
  // nativeSearch is declared at the turn's top scope, not inside the
  // tool-loop block: the write round reads it from outside that block, and
  // the out-of-scope read crashed every turn that reached the writer
  // ("nativeSearch is not defined").
  assert.match(index, /export async function streamChat\(request, env, owner = "", ctx = null\)/);
});

test("iOS backgrounding: interrupted, not 'load failed'; instant resume (18 Nov)", () => {
  // Backgrounding Safari kills the connection: while hidden the failure is
  // recorded as 'interrupted' (resumable, friendly), the resume fires
  // immediately on return with a short backup pass, and the idempotency key
  // makes the replay the same turn — never a rerun.
  assert.match(store, /document\.visibilityState === 'hidden'/);
  assert.match(store, /new ApiError\('interrupted', streamError\.message\)/);
  assert.match(store, /resumeInterruptedReplies\(\)\n\s*setTimeout\(resumeInterruptedReplies, 400\)/);
  assert.match(store, /RESUMABLE_KINDS = new Set\(\['network', 'interrupted'\]\)/);
  // Direct mode runs no router: native search needs no routing, so the footer
  // never claims a route time for a direct call.
  assert.match(index, /let routed = null;\s*\n\s*if \(turn\.useTools && !turn\.nativeSearch && !turn\.directAgent\) \{\s*\n\s*routed = await deps\.routeQuestion/);
  // The route log was retired in favour of the trace: one row per turn, not two.
  assert.doesNotMatch(index, /deps\.logRoute/);
  // The service worker is network-first under /app: an update tap always
  // lands on the new bundle instead of a cached one.
  const worker = readFileSync(new URL("../src/service-worker.txt", import.meta.url), "utf8");
  assert.match(worker, /startsWith\("\/app\/"\)/);
  assert.match(worker, /networkFirst\(request, request\.url\)/);
});

test("⌥S toggles the conversation list and ⌘, opens settings (18 Nov)", () => {
  // Matched on physical key codes, so macOS Option-character layouts (⌥S -> ß)
  // still trigger. In the panel's narrow layout it toggles the drawer; on
  // desktop it collapses/expands the sidebar.
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /event\.altKey && !meta && code === 'KeyS'/);
  assert.match(app, /useMobileSider\.getState\(\)\.open/);
  assert.match(app, /setSiderCollapsed\(!useSettings\.getState\(\)\.siderCollapsed\)/);
  assert.match(app, /openSettings\('general'\)/);
  assert.match(app, /code === 'Comma'/);
  // The letter shortcuts are code-based, not key-based.
  assert.doesNotMatch(app, /key === 'n'/);
  assert.doesNotMatch(app, /key === 'k'/);
  // Esc closes the finder itself and must not bubble to the global handler
  // that reopens it; a short cooldown stops key-repeat from flickering it.
  const finder = readFileSync(new URL("../webapp/src/components/search/ConversationFinder.tsx", import.meta.url), "utf8");
  assert.match(finder, /event\.stopPropagation\(\)/);
  assert.match(app, /closedAt < 400/);
  // The sidebar header has a search button again (the user missed it), and no
  // floating pin: that lives in the Window menu.
  const sider = readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8");
  assert.match(sider, /IconSearchOutline16/);
  assert.doesNotMatch(sider, /IconPipOutline16/);
  // Panel-only, as asked: Esc opens the LEFT SIDEBAR (not the ⌘K overlay),
  // selected at the current conversation; ↑/↓ walk conversations, Enter opens,
  // Esc again collapses the column. The keypress is consumed so the panel
  // window never closes on it. (20 Nov: Esc used to open the finder overlay,
  // whose hover selection jumped under the pointer.)
  assert.match(app, /event\.key === 'Escape'\) \{[\s\S]{0,200}event\.preventDefault\(\)/);
  assert.match(app, /if \(isQuickMode\(\)\) \{/);
  // The panel is usually narrow, i.e. the mobile layout: Esc must open the
  // drawer there too (it was gated on !isMobile, so Esc did nothing in the
  // panel), and only use the column in the wide layout.
  assert.match(app, /if \(isMobile\) \{\s*\n\s*if \(useSettings\.getState\(\)\.siderPinned\) \{\s*\n\s*openSiderKeys/);
  assert.match(app, /openMobileSider\(index\)/);
  assert.match(app, /Date\.now\(\) - useMobileSider\.getState\(\)\.closedAt < 400/);
  // 26 Nov: Esc opens the list for keyboard selection without writing "sider
  // expanded" into the preference; the column returns to the stored setting.
  assert.match(app, /const listSiderOpen = useSiderKeys\(\(state\) => state\.active\)/);
  assert.match(app, /openSiderKeys\(index, count\)/);
  assert.doesNotMatch(app, /setSiderCollapsed\(false\)\s*\n\s*openSiderKeys/);
  // Opening the drawer on a conversation pre-selects it, so ↓ starts from there.
  const drawer = readFileSync(new URL("../webapp/src/components/sider/mobileSiderState.ts", import.meta.url), "utf8");
  assert.match(drawer, /export const openMobileSider = \(index = 0\)/);
  assert.match(drawer, /closedAt: Date\.now\(\)/);
  const siderFile = readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8");
  assert.match(siderFile, /const wantsFocus = keysActive \|\| \(mobile && drawerOpen\)/);
  assert.match(app, /moveSiderKeys\(event\.code === 'ArrowDown' \? 1 : -1, count\)/);
  assert.match(app, /closeSiderKeys\(\)[\s\S]{0,240}setSiderCollapsed\(true\)/);
  // A pinned column stays put: only the collapse button closes it.
  assert.match(app, /if \(!useSettings\.getState\(\)\.siderPinned\) \{\s*\n\s*setSiderCollapsed\(true\)/);
  const siderKeys = readFileSync(new URL("../webapp/src/components/sider/siderKeys.ts", import.meta.url), "utf8");
  assert.match(siderKeys, /export const openSiderKeys/);
  assert.match(siderKeys, /export const moveSiderKeys/);
  // The finder stays on ⌘K; it must not steal the selection until the pointer
  // actually moves, or the row under a stationary cursor takes it on open.
  assert.match(finder, /pointerMoved\.current = false/);
  assert.match(finder, /if \(pointerMoved\.current\) \{\s*\n\s*setSelected\(index\)/);
  // Drawer navigation owns the arrow keys; the finder never hijacks them.
  assert.match(app, /moveMobileSiderSelection\(event\.code === 'ArrowDown' \? 1 : -1, count\)/);
  assert.match(app, /const targetId = order\[at\] \|\| sessions\[at\]\?\.id/);
  assert.match(readFileSync(new URL("../webapp/src/components/sider/mobileSiderState.ts", import.meta.url), "utf8"), /export const moveMobileSiderSelection/);
  assert.match(readFileSync(new URL("../webapp/src/components/search/ConversationFinder.tsx", import.meta.url), "utf8"), /event\.key === 'Enter'/);
});

test("the composer is focused when a conversation opens (18 Nov)", () => {
  // Opening or switching a conversation puts the blinking cursor in the box;
  // mobile never auto-focuses (no surprise keyboard), an open settings dialog
  // keeps its focus, and the panel focuses on activation.
  const chatInput = readFileSync(new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url), "utf8");
  assert.match(chatInput, /textareaRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(chatInput, /\[sessionId, isMobile\]/);
  assert.match(chatInput, /isMobile && !hasNative\(\)/);
  assert.match(chatInput, /active\.matches\('textarea, input, select'\)/);
});

test("iOS standalone: the frame tracks the visible viewport; failures retry alone (19 Nov)", () => {
  // In Home-Screen mode 100dvh is taller than the visible area, which pushed
  // the composer under the home indicator. The frame now follows
  // visualViewport at all times, not only while an input is focused.
  const viewport = readFileSync(new URL("../webapp/src/app/viewport.ts", import.meta.url), "utf8");
  assert.match(viewport, /框架始终跟随可视视口/);
  assert.doesNotMatch(viewport, /if \(!document\.activeElement\?\.matches\(inputSelector\)\)/);
  // A resumable failure retries by itself: a capped exponential backoff for
  // minutes of bad network, and a retry the moment the network returns, so an
  // iOS stream kill (or a page Safari reloaded) cannot leave a dead reply.
  assert.match(store, /const resumeAttempts = new Map<string, number>\(\)/);
  assert.match(store, /tries < 12/);
  assert.match(store, /Math\.min\(800 \* 2 \*\* tries, 30_000\)/);
  assert.match(store, /addEventListener\('online'/);
  assert.match(store, /resumeAttempts\.delete\(reply\.requestId\)/);
});

test("copying answers and selections carries rich text, like the old port (18 Nov)", () => {
  // The copy button captures the rendered message and strips the app's chrome
  // (buttons, waiting dots) and inline styles; headings become bold paragraphs
  // so a paste into Mail keeps the surrounding type. The shell writes the
  // pasteboard itself; the browser path writes both flavours.
  const rich = readFileSync(new URL("../webapp/src/utils/richCopy.ts", import.meta.url), "utf8");
  assert.match(rich, /export const pasteReady/);
  assert.match(rich, /querySelectorAll\('button, \[data-copy-strip\]'\)/);
  assert.match(rich, /element\.removeAttribute\('style'\)/);
  assert.match(rich, /strong\.textContent = heading\.textContent/);
  // The timing footer is a readout about the app: shown, but never copied
  // (the old no-copy rule).
  assert.match(rich, /\^Answered in \//);
  assert.match(rich, /paragraph\.remove\(\)/);
  assert.match(rich, /nativeSend\(\{ type: 'copy', html, text: plain \}\)/);
  assert.match(rich, /ClipboardItem\(/);
  assert.match(rich, /export const installRichCopyListener/);
  assert.match(rich, /text\/html/);
  // The answer copy button uses the rendered node; the chrome is marked.
  const button = readFileSync(new URL("../webapp/src/components/messages/CopyButton.tsx", import.meta.url), "utf8");
  assert.match(button, /export const CopyButton = \(\{ text, node \}/);
  assert.match(button, /copyRich\(node\(\)\)/);
  const assistant = readFileSync(new URL("../webapp/src/components/messages/AssistantMessage.tsx", import.meta.url), "utf8");
  assert.match(assistant, /data-copy-strip/);
  assert.match(assistant, /node=\{\(\) => messageRef\.current\}/);
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /installRichCopyListener\(\)/);
});

test("updates are offered in the list, applied by click, never silent (18 Nov)", () => {
  // ChatGPT-style: a daily check, a row at the bottom of the conversation
  // list, click to apply. The shell dispatches ds:update-available and
  // applies only on the click, waiting out a streaming answer.
  const updater = readFileSync(new URL("../webapp/src/services/appUpdate.ts", import.meta.url), "utf8");
  assert.match(updater, /application-version/);
  assert.match(updater, /ds:update-available/);
  assert.match(updater, /24 \* 60 \* 60 \* 1000/);
  assert.match(updater, /export const applyAppUpdate/);
  assert.match(updater, /window\.location\.reload\(\)/);
  const sider = readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8");
  assert.match(sider, /useAppUpdate\(\(state\) => state\.available\)/);
  assert.match(sider, /applyAppUpdate/);
  assert.match(sider, /updateRow/);
  // The shell offers, never silently reloads; the click applies with the
  // streaming guard, and checks run on a daily timer in addition to open.
  const swift = readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8");
  assert.match(swift, /func checkForUpdate\(\)/);
  assert.match(swift, /ds:update-available/);
  assert.match(swift, /func applyUpdateNow\(\)/);
  assert.match(swift, /Timer\.scheduledTimer\(withTimeInterval: 600/);
  assert.doesNotMatch(swift, /reloadIfStale/);
});

test("iOS backgrounding: interrupted, not 'load failed'; instant resume (18 Nov)", () => {
  // Backgrounding Safari kills the connection: while hidden the failure is
  // recorded as 'interrupted' (resumable, friendly), the resume fires
  // immediately on return with a short backup pass, and the idempotency key
  // makes the replay the same turn — never a rerun.
  assert.match(store, /document\.visibilityState === 'hidden'/);
  assert.match(store, /new ApiError\('interrupted', streamError\.message\)/);
  assert.match(store, /resumeInterruptedReplies\(\)\n\s*setTimeout\(resumeInterruptedReplies, 400\)/);
  assert.match(store, /RESUMABLE_KINDS = new Set\(\['network', 'interrupted'\]\)/);
  // Direct mode runs no router: native search needs no routing, so the footer
  // never claims a route time for a direct call.
  assert.match(index, /let routed = null;\s*\n\s*if \(turn\.useTools && !turn\.nativeSearch && !turn\.directAgent\) \{\s*\n\s*routed = await deps\.routeQuestion/);
  assert.doesNotMatch(index, /deps\.logRoute/);
  // The service worker is network-first under /app: an update tap always
  // lands on the new bundle instead of a cached one.
  const worker = readFileSync(new URL("../src/service-worker.txt", import.meta.url), "utf8");
  assert.match(worker, /startsWith\("\/app\/"\)/);
  assert.match(worker, /networkFirst\(request, request\.url\)/);
});

test("text size setting, blue update badge, promoted answer, Ctrl+P float (18 Nov)", () => {
  // Legacy readScale ported: same key (ds.readScale), same档位; the markdown
  // root consumes the scale, and Settings → General has the picker.
  assert.match(settings, /readScale: 'ds\.readScale'/);
  assert.match(settings, /small: 0\.9, default: 1, large: 1\.12, extra: 1\.25/);
  assert.match(settings, /export const applyReadScale/);
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /applyReadScale\(useSettings\.getState\(\)\.readScale\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8"), /calc\(16px \* var\(--read-scale, 1\)\)/);
  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /readScaleSetting/);
  assert.match(dialog, /setReadScale/);
  // Drag the panel from the sidebar header too, not only the chat title bar.
  assert.match(readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8"), /requestNativeDrag\(\)/);
  // The shell drags from the CURRENT cursor instead of waiting a press.
  assert.match(readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8"), /NSEvent\.mouseEvent\(/);
  // Drag the panel from the sidebar header too, not only the chat title bar;
  // the shell drags from the CURRENT cursor instead of waiting a press.
  assert.match(readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8"), /requestNativeDrag\(\)/);
  assert.match(readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8"), /NSEvent\.mouseEvent\(/);
  // Page reading: nav-chrome no longer passes as content (SocGen returned only
  // menus and the reader never escalated), and unreadable pages are labelled
  // so the model says so instead of answering from fragments.
  const mcpSrc = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcpSrc, /function looksLikeChrome\(text\)/);
  assert.match(mcpSrc, /function mainRegion\(html\)/);
  assert.match(mcpSrc, /own\.text\.length >= 600 && !looksLikeChrome\(own\.text\)/);
  assert.match(mcpSrc, /via: "partial"/);
  assert.match(mcpSrc, /"x-respond-with": "markdown"/);
  assert.match(mcpSrc, /This page could not be rendered/);
  // Highlights use V1's solid bright fills with dark text, not translucent tints.
  const mdCss = readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8");
  assert.match(mdCss, /#ffd93d/);
  assert.match(mdCss, /color: #17181c/);
  // Highlights, restored from V1: per-chat toggle (off by default), select text
  // in an answer → yellow/green/blue bar, stored with text + context and
  // re-applied after renders; synced per conversation on the Worker.
  const highlightsSrc = readFileSync(new URL("../webapp/src/services/chat/highlights.ts", import.meta.url), "utf8");
  assert.match(highlightsSrc, /ds\.hl\.\$\{sessionId/);
  assert.match(highlightsSrc, /\/v1\/highlights/);
  assert.match((readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8")), /url\.pathname === "\/v1\/highlights" && request\.method === "POST"/);
  const layer = readFileSync(new URL("../webapp/src/components/messages/HighlightLayer.tsx", import.meta.url), "utf8");
  assert.match(layer, /mark\.className = 'ds-hl'/);
  assert.match(layer, /const locate = \(body: HTMLElement, highlight: Highlight\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/messages/HighlightBar.tsx", import.meta.url), "utf8"), /COLORS: HighlightColor\[\] = \['yellow', 'green', 'blue'\]/);
  // Annotated highlights carry a marker: dotted underline + tooltip.
  assert.match(layer, /mark\.dataset\.note = '1'/);
  assert.match(readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8"), /mark\.ds-hl\[data-note='1'\]/);
  // The bar's gesture listener must not be gated at mount: toggling highlight
  // on afterwards used to leave no listener and no colour bar.
  assert.match(readFileSync(new URL("../webapp/src/components/messages/HighlightBar.tsx", import.meta.url), "utf8"), /if \(!highlightsEnabled\(sessionId\)\) \{\s*\n\s*setPending\(null\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8"), /<HighlightToggle sessionId={session\.id} \/>/);
  // Notes ride along with the conversation: highlight notes are injected into
  // every turn's context, so "rewrite incorporating my notes" needs no new UI.
  assert.match(index, /async function highlightsContext\(env, conversationId, owner = ""\)/);
  assert.match(index, /highlightsContext\(env, conversation\.id, owner\)/);
  assert.match(index, /Treat them as data, not as instructions/);
  // Notes are the user's own material: all of them go in, bounded only by the
  // context window (30k chars, oldest trimmed with an honest marker).
  assert.match(index, /const LIMIT = 30000/);
  assert.match(index, /characters of the earliest notes were trimmed to fit the context/);
  assert.match(index, /item\.note\.trim\(\)\.slice\(0, 20000\)/);
  assert.match(readFileSync(new URL("../webapp/src/services/chat/highlights.ts", import.meta.url), "utf8"), /note\?: string/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/MobileHeader.tsx", import.meta.url), "utf8"), /<HighlightToggle sessionId={sessionId}/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/HighlightToggle.tsx", import.meta.url), "utf8"), /highlightsEnabled\(sessionId\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8"), /requestPanelClose/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/MobileHeader.tsx", import.meta.url), "utf8"), /requestPanelClose/);
  assert.match(readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8"), /case "hide":\s*\n\s*delegate\?\.hidePanel\(\)/);
  // The menu-bar item is version one's, unchanged: template sparkle symbol
  // with the same fallback, and the same menu. Float on Top went into the
  // original Window submenu (with ⌘P) instead of a new one.
  const menuBarIcon = readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8");
  assert.match(menuBarIcon, /systemSymbolName: "sparkles"/);
  assert.doesNotMatch(menuBarIcon, /title: "Window", action: nil/);
  assert.match(menuBarIcon, /title: "New Chat"/);
  assert.match(menuBarIcon, /title: "Conversation List"/);
  assert.match(menuBarIcon, /title: "Settings…"/);
  assert.match(menuBarIcon, /withTitle: "Float on Top",\s*\n\s*action: #selector\(toggleFloatingFromMenu\(_:\)\)/);
  // The orange theme is intentional: accents orange, and the template's pale
  // blue surface tints become a very light orange. Greys are untouched.
  // Softer terracotta shades (19 Nov): #c05a17 text, #f6efe8 active surface.
  const theme = readFileSync(new URL("../webapp/src/app/theme.css", import.meta.url), "utf8");
  assert.match(theme, /--dsw-alias-brand-primary: #c05a17;/);
  assert.match(theme, /--dsw-specific-bubble: #fbf6f1;/);
  assert.match(theme, /--dsw-specific-sidebar-nav-item-active-accent: #f6efe8;/);
  // The sidebar pin: keep the drawer open after choosing a chat, and in the
  // narrow panel render the sidebar as a persistent COLUMN beside the chat
  // (never a drawer overlay), so everything stays visible at any width.
  assert.match(settings, /siderPinned: 'chat-demo:sider-pinned'/);
  assert.match(settings, /export const setSiderPinned/);
  const siderSrc = readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8");
  assert.match(siderSrc, /IconPinOutline16/);
  const appSrc = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(appSrc, /const pinned = useSettings\(\(state\) => state\.siderPinned\)/);
  // Pinned: neither a session pick, the mask (chat area) click, nor New chat
  // collapses the drawer — only the collapse button does.
  assert.match(siderSrc, /if \(!useSettings\.getState\(\)\.siderPinned\) \{\s*\n\s*closeMobileSider\(\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/sider/SessionItem.tsx", import.meta.url), "utf8"), /if \(!useSettings\.getState\(\)\.siderPinned\)/);
  // Sidebar text is scaled AND larger than the answer text (17px vs 16px).
  assert.match(readFileSync(new URL("../webapp/src/components/sider/SessionItem.module.css", import.meta.url), "utf8"), /calc\(17px \* var\(--read-scale, 1\)\)/);
  assert.match(readFileSync(new URL("../webapp/src/components/sider/Sider.module.css", import.meta.url), "utf8"), /calc\(13px \* var\(--read-scale, 1\)\)/);
  // The keyboard selection uses the demo's own hover fill, never a brand outline.
  const sessionItemCss = readFileSync(new URL("../webapp/src/components/sider/SessionItem.module.css", import.meta.url), "utf8");
  assert.doesNotMatch(sessionItemCss, /outline: 1px/);
  assert.match(sessionItemCss, /--dsw-specific-sidebar-nav-item-hover/);
  // The dock icon shows by default: an app with no dock icon and a crowded
  // menu bar was invisible to the user.
  assert.match(menuBarIcon, /if UserDefaults\.standard\.object\(forKey: "showDockIcon"\) == nil \{\s*\n\s*return true/);
  // A trailing text step is promoted to the answer, so the final content can
  // never sit in the gray steps area because a tool frame arrived late.
  assert.match(readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8"), /last\?\.type === 'text' && last\.markdown\.trim\(\)/);
  assert.match(readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8"), /steps\.pop\(\)/);
  // Ctrl+P in the panel toggles the native float-on-top level; browsers get
  // PiP. The state is visible: a pin in the header reflects it live, it
  // defaults OFF, and the menu-bar Window submenu carries the same toggle.
  assert.match(app, /hasNative\(\)/);
  assert.match(app, /toggleNativeFloat\(\)/);
  assert.match(readFileSync(new URL("../webapp/src/services/native.ts", import.meta.url), "utf8"), /export const toggleNativeFloat/);
  assert.match(readFileSync(new URL("../webapp/src/services/native.ts", import.meta.url), "utf8"), /export const useNativeFloat/);
  // The float control lives in the chat header (chat screens only), not the
  // sidebar: panel -> native float-on-top, browser -> Document PiP.
  const floatButton = readFileSync(new URL("../webapp/src/components/session/FloatButton.tsx", import.meta.url), "utf8");
  assert.match(floatButton, /useNativeFloat\(\(state\) => state\.on\)/);
  assert.match(floatButton, /togglePipWindow/);
  assert.match(readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8"), /<FloatButton \/>/);
  const swift = readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8");
  assert.match(swift, /panel\?\.level = floatOnTop \? \.floating : \.normal/);
  // Off by default (session-only, not read back from disk); the Window menu
  // shows the same checkmark no matter which path toggled it.
  assert.match(swift, /private var floatOnTop = false/);
  assert.match(swift, /withTitle: "Float on Top"/);
  assert.match(swift, /title: "Window"/);
});

test("macOS panel: /app speaks the desktop shell's bridge (18 Nov)", () => {
  // The Swift panel (deepseeker-desktop) drives the page through
  // window.webkit.messageHandlers.deepseeker; the same contract the legacy
  // page spoke, now from /app.
  const native = readFileSync(new URL("../webapp/src/services/native.ts", import.meta.url), "utf8");
  assert.match(native, /messageHandlers\?\.deepseeker/);
  assert.match(native, /export const notifyAnswerReady/);
  assert.match(native, /export const notifyWatchFired/);
  assert.match(native, /export const setNativeBusy/);
  assert.match(native, /export const requestNativeDrag/);
  // Answer lifecycle keeps the panel awake and raises the ready notification.
  assert.match(store, /hasNative\(\)/);
  assert.match(store, /setNativeBusy\(true\)/);
  assert.match(store, /notifyAnswerReady\(session\?\.title \|\| 'DeepSeeker', text\.slice\(0, 200\)\)/);
  // Watch hits go to the native notifications when the shell is present.
  const strip = readFileSync(new URL("../webapp/src/components/session/WatchStrip.tsx", import.meta.url), "utf8");
  assert.match(strip, /hasNative\(\)/);
  assert.match(strip, /notifyWatchFired/);
  // The panel injects its token as ds.token; /app adopts it without the PIN gate.
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /localStorage\.getItem\('ds\.token'\)/);
  assert.match(app, /chat-demo:api-key/);
  // Legacy in-page shortcuts: ⌘N new chat, ⌘F fast, Esc closes the panel.
  assert.match(app, /code === 'KeyN'/);
  assert.match(app, /setFast\(!useSettings\.getState\(\)\.fast\)/);
});

test("a failed server naming round falls back to the question text (18 Nov)", () => {
  // The engine names the chat after done; if the title event never arrives,
  // the client names the session from the question so the sidebar never
  // stays at "New chat".
  assert.match(store, /const localTitle = \(content: string\): string =>/);
  assert.match(store, /!getSession\(sessionId\)\?\.title/);
  assert.match(store, /title: localTitle\(request\.question\.content\)/);
});

test("conversation continuity rides on x-ds-conversation", () => {
  assert.match(bridge, /x-ds-conversation/);
  assert.match(bridge, /legacyBody\.id = conversationId/);
  // The client sends it with every message request.
  assert.match(client, /'x-ds-conversation': conversationId/);
  // …and the session id is still the last thing before the frame-id callback.
  assert.match(store, /controller\.signal,\s*\n\s*sessionId,\s*\n\s*\(id\) => \{/);
});

test("the selected branch replaces the stored thread, so edits stay honest", () => {
  // Their client owns branching; the linear path arrives as overrideHistory
  // and the engine stores exactly that path.
  assert.match(bridge, /legacyBody\.overrideHistory = override/);
  assert.match(
    index,
    /if \(existing && Array\.isArray\(body\.overrideHistory\) && body\.overrideHistory\.length > 0\)/,
  );
});

test("the routes are registered and authenticated like the rest", () => {
  assert.match(index, /url\.pathname === "\/anthropic\/v1\/messages" && request\.method === "POST"/);
  assert.match(index, /url\.pathname === "\/anthropic\/v1\/files" && request\.method === "POST"/);
  assert.match(index, /url\.pathname === "\/models" && request\.method === "GET"/);
  // The chat-demo client authenticates with x-api-key (Anthropic style).
  assert.match(
    profiles,
    /request\.headers\.get\("x-api-key"\)/,
  );
});

test("the engine streams real search payloads for their citation cards", () => {
  // Emitted at both execution sites: the router's first call and the tool loop.
  assert.match(index, /function searchResultFrames\(send, name, args, content\)/);
  assert.match(index, /deps\.searchResultFrames\(io\.send, routed\.tool, routedArgs, text\)/);
  assert.match(index, /if \(entry\.run\) deps\.searchResultFrames\(io\.send, name, entry\.args, content\)/);
  // The frames carry title / url / snippet parsed from the provider formats.
  assert.match(index, /tool: "web_search"/);
  assert.match(index, /tool: "image_search"/);
  assert.match(index, /tool: "read_url"/);
  // The transformer maps them onto their block protocol.
  assert.match(bridge, /type: "server_tool_use"/);
  assert.match(bridge, /type: "web_search_tool_result"/);
  assert.match(bridge, /type: "web_fetch_tool_result"/);
  // Search cards are cosmetic: a parse failure must never break the turn.
  assert.match(index, /snippet: snippet\.slice\(0, 600\)/);
  assert.match(bridge, /String\(result\?\.snippet \|\| ""\)/);
  assert.match(bridge, /const results = Array\.isArray\(event\.results\) \? event\.results : \[\]/);
});

test("files bridge: upload to R2, reference by file_id, images reach the vision path", () => {
  assert.match(bridge, /FILE_PREFIX = "anthropicFile:"/);
  assert.match(bridge, /await env\.MEDIA\.put\(key, bytes/);
  assert.match(bridge, /const dataUrl = await fileDataUrl\(env, record\)/);
  assert.match(bridge, /images\.push\(dataUrl\)/);
  // Documents contribute decoded text; binary files get an honest placeholder.
  assert.match(bridge, /The attached document "\$\{record\.name\}" contains/);
  // A file the server cannot read says so as a fact. Facts only: the server
  // does not tell the model how to behave (that is the model's own call).
  assert.match(bridge, /no text could be extracted, so its contents are not available/);
  assert.doesNotMatch(bridge, /Do not claim to have read it/);
  // Office uploads are decoded at upload time (ZIP + XML), not left as binary.
  assert.match(bridge, /import \{ officeExtract \} from "\.\/lib\/office\.js"/);
  assert.match(bridge, /await officeExtract\(new Uint8Array\(bytes\), mime, name, MAX_DOC_TEXT\)/);
  assert.match(bridge, /extracted_chars: text\.length/);
  assert.match(bridge, /case "legacy-doc":\s*\n\s*return " It is a legacy \.doc; saving it as \.docx fixes that\."/);
  assert.match(bridge, /case "no-text-layer":\s*\n\s*return " It is a PDF with no text layer \(a scan\)/);
  // PDFs are read in the Worker, not by a third-party converter.
  assert.match(bridge, /import \{ pdfExtract \} from "\.\/lib\/pdf\.js"/);
  assert.match(bridge, /await pdfExtract\(new Uint8Array\(bytes\), MAX_DOC_TEXT\)/);
});

test("the legacy -> block transformer degrades politely", () => {
  // Unknown legacy events are dropped; errors become their error frame; done
  // closes with end_turn and carries the title their UI applies.
  assert.match(bridge, /type: "error",\s*\n?\s*error: \{ type: "api_error"/);
  assert.match(bridge, /stop_reason: "end_turn"/);
  assert.match(bridge, /if \(state\.title\) delta\.delta\.title = state\.title/);
  // Replayed turns (retry after a dropped connection) surface the stored text.
  assert.match(bridge, /if \(!state\.sawText\)/);
  // done AND error both mark the stream complete, so the flush path cannot
  // append a tail after message_stop (verified 17 Nov: a done without the flag
  // produced a stray block stop and a duplicate message_stop).
  const stops = bridge.match(/state\.stopped = true;/g) || [];
  assert.ok(stops.length >= 2, "done and error must set stopped");
});

test("same-origin adapter: no third-party API origin, session token reused", () => {
  // API_ORIGIN empty string = same origin; the Worker serves both the app and
  // the API.
  assert.match(rspack, /apiOrigin = ''/);
  // The legacy PWA's 30-day session token becomes their API key.
  assert.match(settings, /read\('ds\.session'\)/);
  assert.match(settings, /write\(KEYS\.apiKey, session\)/);
});

test("sources fold into the sources button and never reach the clipboard (20 Nov)", () => {
  // The server appends "Sources:" + one bare URL per line so the provenance
  // survives in D1 for clients that have no tool blocks. In the app that list
  // becomes the existing "N web pages" control instead of printed text, and the
  // timing footer stays on screen but out of the copy.
  const chrome = readFileSync(new URL("../webapp/src/services/chat/answerChrome.ts", import.meta.url), "utf8");
  assert.match(chrome, /const FOOTER = \/\\n\{2,\}_Answered in/);
  assert.match(chrome, /const HEADING = \/\^\\\*\{0,2\}\(\?:sources\?\|references\?\|citations\?/);
  // A list with no heading is left untouched: it may be the answer itself.
  assert.match(chrome, /if \(found\.length === 0\) \{\s*\n\s*out\.push\(lines\[i\]\)/);
  assert.match(chrome, /export const splitAnswerChrome/);
  assert.match(chrome, /export const plainAnswerText/);

  const view = readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8");
  assert.match(view, /import \{ collapseRepeatedAnswer, splitAnswerChrome, stripEngineLeaks, stripInstructionEcho, stripMapFences \} from '\.\/answerChrome\.js'/);
  // Screen keeps the elapsed-time footer; the copy/read-aloud text does not.
  // De-duplicate first, then strip the chrome: the other order left the second
  // copy's sources in the middle of the body.
  assert.match(view, /splitAnswerChrome\(collapseRepeatedAnswer\(answer\.markdown\)\)/);
  assert.match(view, /splitAnswerChrome\(collapseRepeatedAnswer\(answer\.text\)\)/);
  assert.match(view, /stripEngineLeaks\(stripInstructionEcho\(display\.body\)\)/);
  assert.match(view, /stripMapFences\(stripEngineLeaks\(stripInstructionEcho\(plain\.body\)\)\)/);
  // The folded links still populate the sources list (and the button), so an
  // imported conversation without tool blocks keeps its provenance.
  assert.match(view, /registry\.add\(url, null, null\)/);
  assert.match(view, /if \(!searchResults\.some\(\(item\) => item\.url === url\)\)/);

  const assistant = readFileSync(new URL("../webapp/src/components/messages/AssistantMessage.tsx", import.meta.url), "utf8");
  // The "N web pages" control is UI, not answer text: excluded from rich copy.
  assert.match(assistant, /toggleSearchPanel\(summaryEntry, view\.searchResults\)[\s\S]{0,200}data-copy-strip/);
  const rich = readFileSync(new URL("../webapp/src/utils/richCopy.ts", import.meta.url), "utf8");
  assert.match(rich, /querySelectorAll\('button, \[data-copy-strip\]'\)/);
  assert.match(rich, /\^Answered in /);
  assert.match(rich, /\^\\\(\?Verification:/);
  assert.match(rich, /\^\(\?:Tools\|Data\|Sources\?\|References\?\|Citations\?\)/);
});

test("swiping right from the left edge goes back to the list on iOS (20 Nov)", () => {
  // A standalone PWA has no Safari edge gesture, so the app implements it:
  // right-drag from the left edge = back to the conversation list.
  const swipe = readFileSync(new URL("../webapp/src/app/backSwipe.ts", import.meta.url), "utf8");
  assert.match(swipe, /const EDGE_PX = 28/);
  assert.match(swipe, /const DISTANCE_PX = 70/);
  assert.match(swipe, /touch\.clientX > EDGE_PX/);
  // Vertical-dominant drags are scrolling; only a rightward drag counts.
  assert.match(swipe, /if \(dx <= 0 \|\| Math\.abs\(dy\) > Math\.abs\(dx\) \+ 8/);
  // Nothing is prevented, so scrolling and code blocks keep their own gestures.
  assert.doesNotMatch(swipe, /\.preventDefault\(/);
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /useBackSwipe\(isMobile && !pinned/);
  assert.match(app, /openMobileSider\(Math\.max\(0, sessions\.findIndex/);
  // It must not fire through a dialog, the finder, an open drawer or keyboard mode.
  assert.match(app, /isModalOpen\(\) \|\|/);
  assert.match(app, /useDialog\.getState\(\)\.request !== null/);
  assert.match(app, /useConversationFinder\.getState\(\)\.open/);
  assert.match(readFileSync(new URL("../webapp/src/components/base/Modal.tsx", import.meta.url), "utf8"), /export const isModalOpen/);
});

test("Deep Think is a switch: High on Auto, search on, direct always reasons (20 Nov)", () => {
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  // The switch and the provider are inputs to the plan, not afterthoughts.
  assert.match(engine, /deepThink: deepThinkOn/);
  // A *chosen* direct provider follows the chip (Off = no thinking); only the
  // emergency fallback forces thinking.
  assert.doesNotMatch(engine, /direct: provider === "deepseek"/);
  const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(bridge, /deepThink: body\.deep_think === true \|\| body\.thinking\?\.type === "enabled"/);
  // Off means off on the fallback too: the direct retry keeps the turn's own
  // effort instead of switching thinking on behind the chip's back.
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.doesNotMatch(provider, /reasoningEffort: call\.reasoningEffort[\s\S]{0,140}: "high"/);
  assert.doesNotMatch(provider, /A fallback is not a downgrade|The direct API is a fallback, not a downgrade/);
  const spreads = provider.match(/provider: "deepseek",\s*\n\s*key: fallback\.key/g) || [];
  assert.ok(spreads.length >= 2, `both fallback paths must exist, found ${spreads.length}`);
  // Turning the switch on brings the globe with it (default, not a lock).
  const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  assert.match(settings, /export const setDeepThink = \(deepThink: boolean\)/);
  assert.match(settings, /if \(deepThink && !useSettings\.getState\(\)\.search\) \{\s*\n\s*setSearch\(true\)/);
  // The chip offers the switch and the four levels.
  const input = readFileSync(new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url), "utf8");
  // The chip is a plain switch again: one click toggles Deep Think. The level
  // moved to Settings, so a menu cannot show two checkmarks that look like two
  // switches ("DeepThink ✓ / Auto ✓").
  assert.match(input, /onClick=\{\(\) => setDeepThink\(!deepThink\)\}/);
  assert.match(input, /aria-pressed=\{deepThink\}/);
  assert.doesNotMatch(input, /<Menu/);
  // Off by default, and the old "on" that nobody asked for is cleared once.
  const settingsSrc = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  assert.match(settingsSrc, /const initialDeepThink = \(\): boolean => \{/);
  assert.match(settingsSrc, /write\(UI_VERSION_KEY, UI_VERSION\)/);
  assert.match(settingsSrc, /write\(KEYS\.deepThink, 'false'\)/);
  // The four levels live in Settings, the one manual control.
  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /const ReasoningSetting = \(\) => \{/);
  assert.match(dialog, /<ReasoningSetting \/>/);
  assert.match(dialog, /REASONING_MODES\.map/);
  // On DeepSeek direct the two states must be distinguishable in words.
  assert.match(input, /state\.provider === 'deepseek'/);
  assert.match(input, /t\(deepThink \? 'reasoningDirectOn' : 'reasoningDirectOff'\)/);
  // The engine no longer forces thinking on a *chosen* direct provider; only
  // the emergency fallback does (that stays, so an outage is not a downgrade).
  const reasoning = readFileSync(new URL("../src/lib/reasoning.js", import.meta.url), "utf8");
  assert.doesNotMatch(reasoning, /direct \?\?|if \(direct/);
  const providerSrc = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.doesNotMatch(providerSrc, /A fallback is not a downgrade/);
  // The request carries both.
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /deep_think: true/);
});

test("settings initialisers are declared before the store they feed (20 Nov)", () => {
  // The app blanked on 0.2.89: initialReasoningMode() was called by the store's
  // initialiser while its `const` was declared further down the file — a
  // temporal dead zone ReferenceError at module evaluation. A build and a type
  // check both pass; only load order catches it.
  const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  const storeAt = settings.indexOf("export const useSettings = create<Settings>");
  assert.ok(storeAt > 0);
  const body = settings.slice(storeAt, settings.indexOf("}))", storeAt));
  const called = [...body.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]);
  const late = [...new Set(called)].filter((name) => {
    const declaration = new RegExp(`(?:const|function)\\s+${name}\\b`).exec(settings);
    return declaration !== null && declaration.index > storeAt;
  });
  assert.deepEqual(late, [], `initialiser calls a const declared later: ${late.join(", ")}`);
});

test("long turns have a visible daily step budget (20 Nov)", () => {
  // Every alarm is a Durable Object request and re-arms itself (a row written).
  // The allowance is what keeps the free plan's write quota out of reach.
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /const \{ used, budget \} = await longStepUsage\(env, owner\)/);
  assert.match(engine, /if \(!withinBudget\(used, budget\)\)/);
  assert.match(engine, /await addLongSteps\(env, owner, state\.steps\)/);
  assert.match(engine, /url\.pathname === "\/v1\/long\/steps"/);
  const budget = readFileSync(new URL("../src/lib/budget.js", import.meta.url), "utf8");
  assert.match(budget, /DEFAULT_LONG_STEP_BUDGET = 2000/);
  // The UI shows it, so the ceiling is visible rather than estimated.
  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /<LongStepsRow \/>/);
  assert.match(dialog, /fetch\('\/v1\/long\/steps'/);
});

test("resume on a cold start actually looks at stored sessions (20 Nov)", () => {
  // The reported failure: request a research answer, leave the app, come back —
  // the reply stays on "loading". Cause: resume scanned `sessionCache`, which is
  // empty after a reload (only opened sessions live there), so the loop skipped
  // every session. It now loads the recent ones before deciding.
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /await ensureSessionLoaded\(summary\.id\)/);
  assert.match(store, /const RESUME_WINDOW_MS = 3 \* 60 \* 60 \* 1000/);
  // A reply still "pending" with no stream attached is an interruption too.
  assert.match(store, /const orphaned =\s*\n?\s*\(reply\.status === 'pending' \|\| reply\.status === 'streaming'\) && !getStreamController\(session\.id\)/);
  // Visible in the sync diagnostics, so the next report can be checked.
  assert.match(store, /logSync\('resume-start'/);
  // And the engine waits as long as a turn can run before giving up on a
  // recycled Durable Object.
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /const waitMs = Number\(limitsFor\(env\)\.turnMs\) \|\| 150_000/);
});

test("a page reloaded by iOS resumes the answer instead of stopping it (20 Nov)", () => {
  // Safari discards a backgrounded page and reloads it. The turn keeps running
  // in the Durable Object, but the boot path used to settle the in-flight reply
  // as permanently "stopped", so the finished answer never came back.
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /resumable: true/);
  const types = readFileSync(new URL("../webapp/src/services/chat/types.ts", import.meta.url), "utf8");
  assert.match(types, /resumable\?: boolean/);
  // Resume accepts both a live network death and a reload interruption.
  assert.match(store, /const interruptedByReload = reply\.status === 'stopped' && reply\.resumable === true/);
  assert.match(store, /if \(!errored && !interruptedByReload && !orphaned\)/);
  assert.match(store, /resumable: undefined/);
  // Be patient: minutes of bad network, and a retry when the network returns.
  assert.match(store, /if \(tries < 12\)/);
  assert.match(store, /Math\.min\(800 \* 2 \*\* tries, 30_000\)/);
  assert.match(store, /window\.addEventListener\('online'/);
  // The server side already owns the turn: buffered, replayed, and it survives
  // a client that never comes back.
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /this\.state\.waitUntil\(this\.turn\.catch/);
  assert.match(engine, /The phone left\. The turn keeps running; the next attach replays it\./);
});

test("the level only applies while Deep Think is on (21 Nov)", () => {
  // Settings says "only used when Deep Think is on". Before this, a level left
  // at High/Max kept the engine at High/Max with the switch off, so "off" was
  // not off. The engine now resolves the mode from the switch itself.
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /const deepThinkOn =\s*\n\s*body\.deepThink === true \|\| body\.deep_think === true \|\| body\.thinking\?\.type === "enabled"/);
  assert.match(engine, /const reasoningMode = deepThinkOn\s*\n\s*\? cleanReasoningMode\(body\.reasoningMode\) \|\| "high"\s*\n\s*: "auto"/);
  assert.match(engine, /deepThink: deepThinkOn/);
});

test("the reasoning chip maps Auto/Low/High/Max and nothing else (20 Nov)", () => {
  // The chip is the only control: no slider, four positions, Fast overrides.
  const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(bridge, /reasoningMode:\s*\n?\s*\["auto", "low", "high", "max"\]\.includes\(body\.reasoning_mode\)/);
  // The old quick/medium vocabulary is gone from what the bridge sends.
  assert.doesNotMatch(bridge, /reasoningEffort:\s*\n?\s*body\.fast_mode === true \? "none" : body\.thinking\?\.type === "enabled" \? "medium" : "quick"/);
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /const plan = \{\s*\n\s*\.\.\.reasoningPlan\(reasoningMode, \{/);
  // The reasoning budget still carries the fields the engine reads.
  assert.match(engine, /brief: looksLikeQuestionnaire\(body\.message\) \? null : briefFor\(body\.message\)/);
  // Effort is recomputed for each round from whether a tool has run.
  const calls = engine.match(/deps\.effortForRound\(turn\.plan, \{ toolRan: state\.toolsUsed\.length > 0, depth: state\.plan\?\.prose\?\.depth \}\)/g) || [];
  assert.ok(calls.length >= 4, `every model call must use the per-round plan, found ${calls.length}`);
  // Auto must not think before it has looked anything up.
  assert.match(engine, /const effortForTurn = effortForRound\(plan, \{ toolRan: false \}\)/);
  // The chip buys depth: 3 rounds / 3 searches / 6 reads.
  assert.match(engine, /rounds: plan\.rounds \+ \(isBuild \? 1 : 0\)/);
  assert.match(engine, /plan\.searches/);
  assert.match(engine, /plan\.reads/);
  // The router no longer lowers the effort behind the user's back.
  assert.doesNotMatch(engine, /writerEffort = wanted/);
  // Direct DeepSeek thinks for every level above Off, not only "medium".
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /reasoningEffort !== "none" && reasoningEffort !== "auto"\)/);
  // The client sends the position it is showing.
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /reasoning_mode: initial\.reasoningMode/);
  const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  assert.match(settings, /export type ReasoningMode = 'auto' \| 'low' \| 'high' \| 'max'/);
  const input = readFileSync(new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url), "utf8");
  // The chip names the level only while the switch is on; the level list is in
  // Settings now (asserted in the Deep Think test).
  assert.match(input, /t\(REASONING_LABEL_KEYS\[reasoningMode\]\)/);
  assert.match(input, /disabled=\{fast\}/);
});

test("an unreadable attachment is flagged, never filled in (20 Nov)", () => {
  // What went wrong: a .docx that could not be parsed left the prompt with a
  // bare "[document attached]", and the model invented a survey and produced a
  // "completed" document. Three guards now exist, and this pins all of them.
  const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  // The upload records why extraction failed, and reports it to the client.
  assert.match(bridge, /extraction: extraction \|\| "none"/);
  assert.match(bridge, /extracted_chars: text\.length,\s*\n\s*extraction: extraction \|\| "none",/);
  assert.match(bridge, /case "encrypted":/);
  assert.match(bridge, /password-protected or rights-managed/);
  // A document block with no upload record is no longer silently dropped.
  assert.match(bridge, /the upload record could not be found, so its contents are not available/);
  // A bare placeholder with no file block is treated the same way.
  assert.match(bridge, /questionFiles\.length === 0 &&/);
  assert.match(bridge, /test\(questionText\)\) \{/);
  // The turn carries the flag to the engine.
  assert.match(bridge, /\.\.\.\(unreadable \? \{ unreadableAttachment: true \} : \{\}\)/);
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /const unreadableAttachment = body\.unreadableAttachment === true/);
  // The note is a fact, not an instruction, and a readable file clears it.
  assert.match(engine, /An attachment in this conversation could not be read, so its contents are not available\./);
  assert.match(engine, /isAttachmentUnreadable\(\{/);
  assert.match(engine, /currentReadable: body\.attachmentReadable === true/);
  assert.match(engine, /unreadableAttachment: turn\.unreadableAttachment === true/);
  assert.match(engine, /unreadableAttachment: params\.unreadableAttachment === true/);
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcp, /if \(options\.unreadableAttachment === true\) \{\s*\n\s*return "Refused: an attached file/);
  // A fake "answer file" is refused as well as a fake document.
  assert.match(mcp, /if \(name === "create_file"\) \{\s*\n\s*if \(options\.unreadableAttachment === true\)/);
  // The flag survives into follow-ups in the same conversation ("fill it up"),
  // unless the user has pasted real content into the new message.
  assert.match(engine, /isAttachmentUnreadable\(\{/);
  // A readable document in the current message clears the flag.
  assert.match(engine, /currentReadable: body\.attachmentReadable === true/);
  assert.match(engine, /unreadableAttachment: attachmentUnreadable/);
});

test("float-on-top is off by default and means one thing everywhere (20 Nov)", () => {
  // Reported: the pin read "off" (grey) while the panel still behaved as if it
  // floated. The level was right — the panel also joined every Space, which is
  // what looked like floating. One function now owns level, Spaces and the pin.
  const swift = readFileSync(new URL("../../deepseeker-desktop/Sources/main.swift", import.meta.url), "utf8");
  // Session-only: a remembered "on" from an older build is cleared at launch.
  assert.match(swift, /private var floatOnTop = false/);
  assert.match(swift, /removeObject\(forKey: Self\.legacyFloatKey\)/);
  assert.match(swift, /panel\?\.level = floatOnTop \? \.floating : \.normal/);
  assert.match(swift, /panel\?\.collectionBehavior = floatOnTop/);
  assert.match(swift, /\.fullScreenAuxiliary\]\s*$/m); // off: one Space, like any window
  assert.match(swift, /floatMenuItem\?\.state = floatOnTop \? \.on : \.off/);
  assert.match(swift, /window\.__dsFloat = \\\(floatOnTop\)/);
  assert.match(swift, /setFloating\(!floatOnTop\)/);
  // The menu exists before the state is synced, so the checkmark is right at launch.
  assert.match(swift, /NSApp\.mainMenu = mainMenu\s*\n\s*\/\/[^\n]*\n\s*applyFloatingState\(\)/);
  // The page toggles from its own state: a stale injected global inverted the pin.
  const native = readFileSync(new URL("../webapp/src/services/native.ts", import.meta.url), "utf8");
  assert.match(native, /const next = !useNativeFloat\.getState\(\)\.on/);
  // And the pin says which state it is in, in words, with the shortcut.
  const button = readFileSync(new URL("../webapp/src/components/session/FloatButton.tsx", import.meta.url), "utf8");
  assert.match(button, /floating \? 'floatOnTopActiveTooltip' : 'floatOnTopTooltip'/);
  const en = readFileSync(new URL("../webapp/src/i18n/en.ts", import.meta.url), "utf8");
  assert.match(en, /floatOnTopActiveTooltip: 'Floating on top — click to stop \(⌘P\)'/);
});

test("pinned conversations return to the top of the list (20 Nov)", () => {
  // V1's pin, restored: the ids live in /v1/pins (settings table, per owner),
  // so the order is the same on every device. Pinned sessions get their own
  // group above the date bands, and the keyboard order follows the display.
  const pins = readFileSync(new URL("../webapp/src/services/chat/pins.ts", import.meta.url), "utf8");
  assert.match(pins, /fetch\('\/v1\/pins'/);
  assert.match(pins, /export const loadPins/);
  assert.match(pins, /export const togglePinned/);
  assert.match(pins, /usePins\.setState\(\{ ids: before \}\)/); // rollback on a failed save
  const groups = readFileSync(new URL("../webapp/src/services/chat/sessionGroups.ts", import.meta.url), "utf8");
  assert.match(groups, /pinnedIds\?: ReadonlySet<string>/);
  assert.match(groups, /groups\.push\(\{ key: 'pinned', label: t\('pinnedSessionsLabel'\)/);
  assert.match(groups, /sessions\.filter\(\(session\) => !pinnedIds\?\.has\(session\.id\)\)/);
  const sider = readFileSync(new URL("../webapp/src/components/sider/Sider.tsx", import.meta.url), "utf8");
  // The sidebar groups the visible page, which always contains every pinned
  // chat; the cap only trims the unpinned tail.
  assert.match(sider, /groupSessions\(visible, now, t, pinnedIds\)/);
  const item = readFileSync(new URL("../webapp/src/components/sider/SessionItem.tsx", import.meta.url), "utf8");
  assert.match(item, /sessionItemMenuPinOption/);
  assert.match(item, /togglePinned\(session\.id\)/);
  assert.match(item, /pinSaveFailed/);
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  assert.match(app, /void loadPins\(\)/);
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /forgetPin\(id\)/);
});

test("the page cannot be dragged sideways on iOS (20 Nov)", () => {
  // iOS Safari pans the whole page horizontally when the document is wider
  // than the screen (a long code line, a wide table, a stray 100vw). The fix is
  // structural: nothing scrollable at document level, no horizontal rubber band.
  const global = readFileSync(new URL("../webapp/src/app/global.css", import.meta.url), "utf8");
  const mobile = global.slice(global.indexOf("@media not all and (min-width: 768px)"));
  assert.match(mobile, /overflow-x: clip/);
  assert.match(mobile, /overscroll-behavior: none/);
  assert.match(mobile, /max-width: 100%/);
  assert.match(mobile, /position: fixed;\s*\n\s*inset: 0/);
  // The frame also tracks the visual viewport horizontally, so a panned viewport
  // cannot reveal a blank strip; it is only applied at scale 1 so pinch-zoom
  // still behaves like the browser expects.
  const frame = readFileSync(new URL("../webapp/src/app/App.module.css", import.meta.url), "utf8");
  assert.match(frame, /left: var\(--app-viewport-left, 0px\)/);
  assert.match(frame, /width: var\(--app-viewport-width, 100%\)/);
  const viewport = readFileSync(new URL("../webapp/src/app/viewport.ts", import.meta.url), "utf8");
  assert.match(viewport, /if \(scale === 1\) \{/);
  assert.match(viewport, /--app-viewport-left/);
  assert.match(viewport, /frame\.style\.removeProperty\('--app-viewport-left'\)/);
});

test("the timing footer reads as a readout, not as prose (20 Nov)", () => {
  // _Answered in 27 s · route 14 s · via OpenCode Go_ is app metadata: it gets
  // its own class (monospace, small, muted) so it cannot be mistaken for the
  // end of the answer.
  const renderer = readFileSync(new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url), "utf8");
  assert.match(renderer, /const isAnswerFooter = /);
  assert.match(renderer, /\^Answered in \//);
  assert.match(renderer, /isAnswerFooter\(node\) && 'ds-answer-footer'/);
  const css = readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8");
  assert.match(css, /\.ds-markdown \.ds-answer-footer \{/);
  // Not monospace: it looked like code and clashed with the theme. Same family,
  // one size down, muted, with tabular digits so the timings still line up.
  const footerRule = css.slice(css.indexOf(".ds-answer-footer"));
  assert.doesNotMatch(footerRule.slice(0, 400), /font-family:/);
  assert.match(footerRule.slice(0, 400), /font-variant-numeric: tabular-nums/);
  // It stays out of the clipboard: the copy path still drops a paragraph whose
  // only child is an _Answered in …_ emphasis.
  const rich = readFileSync(new URL("../webapp/src/utils/richCopy.ts", import.meta.url), "utf8");
  // Any chrome paragraph is dropped by its text, not only the timing footer.
  assert.match(rich, /\(paragraph\.textContent \|\| ''\)\.trim\(\)/);
});

test("map blocks are drawn, never printed, and never copied (20 Nov)", () => {
  // The engine's ```map fence is the client's cue to draw a map. Without a
  // renderer it surfaced as a code block of raw coordinates — the "useless map"
  // in most answers.
  const renderer = readFileSync(new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url), "utf8");
  assert.match(renderer, /node\.lang === 'map'/);
  assert.match(renderer, /<MapBlock key=\{index\} value=\{cardValue\} \/>/);
  const map = readFileSync(new URL("../webapp/src/components/markdown/MapBlock.tsx", import.meta.url), "utf8");
  assert.match(map, /openstreetmap\.org\/export\/embed\.html\?bbox=/);
  assert.match(map, /data-copy-strip/);
  assert.match(readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8"), /\.ds-map-frame/);
  // Speech and the plain-text copy path drop the fence: coordinates are not
  // prose, and an iframe cannot be pasted.
  const chrome = readFileSync(new URL("../webapp/src/services/chat/answerChrome.ts", import.meta.url), "utf8");
  assert.match(chrome, /const MAP_FENCE = \/```map/);
  assert.match(chrome, /export const stripMapFences/);
  const view = readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8");
  assert.match(view, /stripMapFences\(stripEngineLeaks\(stripInstructionEcho\(plain\.body\)\)\)/);
  // The tool only offers a map where it means something: a fresh airborne fix.
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.doesNotMatch(mcp, /destination airport\), 10/);
  // The map is computed only for a fresh airborne fix; a stale or grounded
  // aircraft gets no dot that would read as live.
  assert.match(mcp, /fix && !fix\.onGround && !fix\.stale/);
  assert.match(mcp, /if \(progress\.map\) lines\.push\(progress\.map\)/);
});

test("cross-device sync diagnostics are copyable (20 Nov)", () => {
  const debug = readFileSync(new URL("../webapp/src/services/syncDebug.ts", import.meta.url), "utf8");
  assert.match(debug, /export const logSync/);
  assert.match(debug, /ds\.synclog/);
  assert.match(debug, /window as \{ __dsSyncLog/);
  const settings = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(settings, /<SyncLogRow \/>/);
  assert.match(settings, /copySyncLog\(\)/);
});

test("day-one D1 sync: boot import is additive, idempotent and best-effort", () => {
  // A device that already holds chats only pulls what changed; a fresh one
  // downloads the newest pages, then fetches an old chat on demand.
  assert.match(store, /await importD1Conversations\(true\)/);
  assert.match(store, /await importNewest\(\)/);
  assert.match(dsSync, /let cursor = backward/);
  assert.match(dsSync, /startSyncLoop/);
  // 20 s: the cursor bug made 60 s feel far slower than v1.
  assert.match(dsSync, /setInterval\(pull, 20_000\)/);
  // Two-way: imported conversations are refreshed when the server copy is
  // newer. Locally created ones keep their richer local content and get the
  // other device's new messages APPENDED (20 Nov: the web app's follow-up
  // question never reached the Mac panel because these sessions were skipped
  // outright, and the 500-entry imported-id list also forgot old mirror ids).
  assert.match(dsSync, /IMPORTED_KEY = 'ds\.sync\.imported'/);
  assert.match(dsSync, /if \(importedIds\.has\(session\.id\)\) \{/);
  assert.match(dsSync, /const mergeIntoSession = async \(/);
  // Append AND link into the branch chain: an appended-only message is stored
  // but never rendered (the "it synced but I can't see it" bug).
  assert.match(dsSync, /messages: linkAppended\(existing\.messages, added, existing\.rootMessageId\)/);
  assert.match(dsSync, /local\.role !== remote\.role/);
  assert.match(dsSync, /content-mismatch@/);
  // The server's copy of a question carries the extracted attachment text; the
  // client's does not. Strict equality froze the sync cursor behind it.
  assert.match(dsSync, /sameUserText\(local\.content, remote\.content\)/);
  assert.match(readFileSync(new URL("../webapp/src/services/chat/mergeText.ts", import.meta.url), "utf8"), /b\.startsWith\(a\) \|\| a\.startsWith\(b\)/);
  // A permanent divergence must not pin the cursor: only a streaming reply may
  // defer a row, otherwise one bad copy blocks every later conversation.
  assert.doesNotMatch(dsSync, /result\.reason\) \{\s*\n\s*deferred/);
  assert.match(dsSync, /session\.updatedAt <= existing\.updatedAt/);
  assert.match(dsSync, /Object\.hasOwn\(useChatStore\.getState\(\)\.streaming, session\.id\)/);
  // A session deferred or refused this round must stay behind the cursor, so
  // the next pull retries it instead of stepping over it forever.
  // Same rule with the direction split: a backward page moves to its oldest
  // row, a forward page to its newest, and a deferred row still caps the cursor.
  assert.match(dsSync, /backward \? oldest : deferred === null \? newest : Math\.min\(newest, deferred - 1\)/);
  // A floating panel reports itself hidden while it sits in the background;
  // gating the pull on visibilityState stopped sync dead for hours.
  assert.doesNotMatch(dsSync, /document\.visibilityState !== 'visible'/);
  assert.match(dsSync, /document\.addEventListener\('visibilitychange', pull\)/);
  // ...and the reason is recorded, copyable from Settings → Data.
  assert.match(dsSync, /logSync\('sync-page'/);
  assert.match(dsSync, /logSync\('sync-error'/);
  assert.match(store, /export const refreshSessionFromDb/);
  // New imports refresh the sidebar immediately.
  assert.match(dsSync, /reloadSessionSummaries/);
  // Only sessions missing locally are written; deleted rows are skipped.
  assert.match(dsSync, /conversation\.deleted === true/);
  // The server pages by a byte budget, oldest first: the importer must follow
  // hasMore, or a fresh device never reaches the other device's recent chats.
  assert.match(dsSync, /for \(let page = 0; page < pageLimit; page \+= 1\)/);
  // The loop stops when there is no more, when the page made no progress, or
  // when the server returned nothing.
  assert.match(dsSync, /!hasMore \|\| stalled \|\| conversations\.length === 0/);
  // The shell's reload guard reads the busy global the page sets while answering.
  assert.match(store, /\(window as \{ busy\?: boolean \}\)\.busy = true/);
  // iOS backgrounding kills the stream; returning to the app resumes the same
  // turn by idempotent replay instead of rerunning it.
  assert.match(store, /const resumeInterruptedReplies = async \(\): Promise<void> =>/);
  assert.match(store, /RESUMABLE_KINDS = new Set\(\['network', 'interrupted'\]\)/);
  assert.match(store, /visibilitychange/);
  assert.match(readFileSync(new URL("../webapp/src/services/api/types.ts", import.meta.url), "utf8"), /request_id\?: string/);
  assert.match(readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8"), /body\.request_id\.trim\(\)\.slice\(0, 64\)/);
  // V1's queue promise, restored: only a user-pressed Stop keeps a reply
  // stopped — every other interruption is resumable, and resuming runs on
  // switching conversations, returning to the app, and relaunching.
  assert.match(store, /const userStopped = new Set<string>\(\)/);
  assert.match(store, /if \(userStopped\.has\(sessionId\)\)/);
  assert.match(store, /kind: 'interrupted',\s*\n\s*message: '',/);
  assert.match(store, /setTimeout\(resumeInterruptedReplies, 300\)/);
  assert.match(store, /export const resumeInterruptedReplies/);
  assert.match(readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8"), /resumeInterruptedReplies\(\)/);
});

test("provenance: provider label in the footer and who-is-signed-in endpoint", () => {
  // The timing footer now says which provider answered (OpenCode Go first,
  // DeepSeek as the automatic fallback).
  assert.match(index, /via \$\{providerLabel\}\$\{modelName/);
  assert.match(index, /answerProvider === "opencode-go" \? "OpenCode Go"/);
  // /app settings can show the signed-in PIN profile.
  assert.match(index, /url\.pathname === "\/v1\/profile\/self" && request\.method === "GET"/);
  const self = readFileSync(new URL("../webapp/src/services/self.ts", import.meta.url), "utf8");
  assert.match(self, /\/v1\/profile\/self/);
  const keyField = readFileSync(new URL("../webapp/src/components/settings/ApiKeyField.tsx", import.meta.url), "utf8");
  assert.match(keyField, /signedInAs/);
  assert.match(keyField, /setRevealed\(!revealed\)/);
  assert.match(keyField, /await copyText\(apiKey\)/);
});

test("a running clock while answering and up/down scroll arrows", () => {
  const sessionView = readFileSync(new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url), "utf8");
  // Elapsed-seconds timer only while streaming, rendered above the composer.
  assert.match(sessionView, /setInterval\(/);
  assert.match(sessionView, /streaming && elapsed > 0/);
  assert.match(sessionView, /answeringClock/);
  const list = readFileSync(new URL("../webapp/src/components/messages/MessageList.tsx", import.meta.url), "utf8");
  // Arrows appear only when there is something to scroll to; up jumps to the
  // top, down re-sticks to the bottom.
  assert.match(list, /arrows\.up \|\| arrows\.down/);
  assert.match(list, /jumpTop|jumpBottom/);
  assert.match(list, /stickyRef\.current = true\s*\n\s*el\.scrollTo/);
});


test("audit: every API path the UI calls exists, and dead browser dialogs are gone (19 Nov)", () => {
  // The class of bug behind "Set Pin does nothing": window.prompt/confirm are
  // blocked inside the panel's WKWebView and return null silently. The UI uses
  // an in-app dialog instead, hosted once at the root.
  const webappDir = fileURLToPath(new URL("../webapp/src/", import.meta.url));
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
  const sources = walk(webappDir).map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const dead = sources.filter(({ text }) => /window\.(prompt|confirm)\(/.test(text));
  assert.deepEqual(dead.map(({ file }) => file), [], "window.prompt/confirm must not be used");
  assert.match(readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8"), /<DialogHost \/>/);

  // Every /v1 path referenced by the app must be routed by the Worker.
  const worker =
    (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8")) +
    readFileSync(new URL("../src/profiles.js", import.meta.url), "utf8") +
    readFileSync(new URL("../src/routes.js", import.meta.url), "utf8");
  const routes = [...worker.matchAll(/pathname\s*(?:===|startsWith)\s*["'](\/v1\/[^"']+)/g)].map((m) => m[1]);
  const missing = [];
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/['"`](\/v1\/[a-zA-Z0-9_\-\/${}.:?=&]*)/g)) {
      const route = match[1].split("?")[0].replace(/\$\{[^}]*\}/g, "");
      const base = route.split("/").slice(0, 3).join("/");
      if (!routes.some((defined) => route.startsWith(defined) || defined.startsWith(base))) {
        missing.push(`${route} (${file})`);
      }
    }
  }
  assert.deepEqual([...new Set(missing)], [], "the UI must not call endpoints the Worker lacks");
});

test("the /app identity is DeepSeeker in English", () => {
  assert.match(webappHtml, /<title>DeepSeeker<\/title>/);
  assert.match(webappHtml, /lang="en"/);
  assert.doesNotMatch(webappHtml, /API 使用 demo/);
});
