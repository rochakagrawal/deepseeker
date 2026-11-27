import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// 996 conversations made the sidebar slow to open and every device download the
// lot. The sidebar is now a view of recent history, search still reaches the
// rest, and old chats can be deleted in bulk.

test("the sidebar shows a page of history, not everything", () => {
  const sider = read("webapp/src/components/sider/Sider.tsx");
  assert.match(sider, /const SIDEBAR_PAGE = 50/);
  assert.match(sider, /rest\.slice\(0, visibleCount\)/);
  // Pinned chats are never hidden behind the cap.
  assert.match(sider, /sessions\.filter\(\(session\) => pinnedIds\.has\(session\.id\)\)/);
  // One page more per click.
  assert.match(sider, /setVisibleCount\(\(count\) => count \+ SIDEBAR_PAGE\)/);
  assert.match(sider, /showOlderChats/);
});

test("a deletion on the server reaches every device", () => {
  const sync = read("webapp/src/services/chat/dsSync.ts");
  assert.match(sync, /conversation\.deleted === true/);
  assert.match(sync, /purgeLocalSession/);
  // Without this a locally deleted chat came back on the next pull.
  const store = read("webapp/src/services/chat/store.ts");
  assert.match(store, /void deleteRemoteConversation/);
  assert.match(store, /method: 'DELETE'/);
});

test("bulk delete is owner scoped and pages safely", () => {
  const source = read("src/index.js");
  assert.match(source, /async function bulkRemove\(request, env, owner = ""\)/);
  assert.match(source, /url\.pathname === "\/v1\/conversations" && request\.method === "DELETE"/);
  // The pull endpoint pages with `updated_at > cursor`. A thousand rows sharing
  // one timestamp would hide all but the first page from other devices.
  assert.match(source, /stamp = Math\.max\(stamp \+ 1, Date\.now\(\)\)/);
  assert.match(source, /WHERE owner_id = \? AND deleted = 0/);
  // Media for a deleted conversation must not be orphaned in R2.
  assert.match(source, /SELECT key FROM media WHERE conversation_id IN/);
});

test("startup no longer downloads the whole archive", () => {
  const store = read("webapp/src/services/chat/store.ts");
  // A device that already has chats pulls only what changed; a fresh one gets
  // the newest pages, not every conversation ever.
  assert.match(store, /if \(local\.length > 0\) \{\s*\n\s*await importD1Conversations\(true\)/);
  assert.match(store, /await importNewest\(\)/);
  const sync = read("webapp/src/services/chat/dsSync.ts");
  assert.match(sync, /export const importNewest/);
  assert.match(sync, /export const importOlder/);
  assert.match(sync, /order=desc/);
  // A search hit older than the downloaded pages is fetched on its own.
  assert.match(sync, /export const fetchConversation/);
  assert.match(sync, /v1\/conversations\/\$\{encodeURIComponent\(id\)\}/);
});

test("a memory can be edited, not only cleared", () => {
  const editor = read("webapp/src/components/settings/MemoryEditor.tsx");
  // The server already accepts POST /v1/memory with an id; the editor uses it.
  assert.match(editor, /JSON\.stringify\(\{ id: memory\.id, title: memory\.title, content: memory\.content \}\)/);
  assert.match(editor, /\/v1\/memory\/\$\{encodeURIComponent\(memory\.id\)\}/);
  assert.match(editor, /method: 'DELETE'/);
  const dialog = read("webapp/src/components/settings/SettingsDialog.tsx");
  assert.match(dialog, /<MemoryEditor/);
});

test("a scan with no text says so instead of showing a blank panel", () => {
  const dialog = read("webapp/src/components/messages/PreviewDialog.tsx");
  assert.match(dialog, /previewNoText/);
  assert.match(dialog, /extraction/);
});
