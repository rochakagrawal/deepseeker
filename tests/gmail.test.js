import assert from "node:assert/strict";
import test from "node:test";
import { formatGmailMessages, gmailQueryFor } from "../src/mcp.js";
import { PRIVATE_EVIDENCE_TOOLS, WEB_SOURCE_TOOLS } from "../src/stepped.js";

// "Do I have any unread emails today?" was answered with "the listing carries
// no read or unread flag" because the list never included the label. These are
// the facts the model is given, and the query it is given them for.

test("an unread question becomes an unread query", () => {
  assert.equal(gmailQueryFor("Do I have any unread emails today?", ""), "is:unread newer_than:1d");
  assert.equal(gmailQueryFor("Any unread from the bank?", "from:bank"), "is:unread from:bank");
  // Already narrowed by the caller: left exactly as it was.
  assert.equal(gmailQueryFor("unread?", "is:unread newer_than:2d"), "is:unread newer_than:2d");
});

test("a question with no clue asks for recent mail, not the whole archive", () => {
  assert.equal(gmailQueryFor("show me important mail", ""), "newer_than:30d");
  assert.equal(gmailQueryFor("what arrived today?", ""), "newer_than:1d");
});

test("read state comes from the labels, and is not invented when absent", () => {
  const withLabels = formatGmailMessages(
    [{ messageId: "1", sender: "a@b.c", subject: "Hi", messageText: "Body", labelIds: ["INBOX", "UNREAD"] }],
    1,
  );
  assert.match(withLabels, /unread: yes/);

  const read = formatGmailMessages(
    [{ messageId: "2", sender: "a@b.c", subject: "Hi", messageText: "Body", labelIds: ["INBOX"] }],
    1,
  );
  assert.match(read, /unread: no/);

  // No labels in the payload: say nothing rather than claim it was read.
  const unknown = formatGmailMessages(
    [{ messageId: "3", sender: "a@b.c", subject: "Hi", messageText: "Body" }],
    1,
  );
  assert.doesNotMatch(unknown, /unread:/);
});

test("the query travels with the list, so the count can be stated", () => {
  const text = formatGmailMessages(
    [{ messageId: "1", sender: "a@b.c", subject: "Hi", messageText: "Body", isUnread: true }],
    10,
    "is:unread newer_than:1d",
  );
  // Every row of an is:unread search is unread by definition; saying so is a
  // fact from the query, not an assumption.
  assert.match(text, /Gmail query: is:unread newer_than:1d/);
  assert.match(text, /unread: yes/);
  // Not "10 of 201": that estimate is the mailbox, not the query.
  assert.match(text, /showing 1/);
  assert.doesNotMatch(text, /of 10/);
});

test("private mail and calendar output never becomes a source", () => {
  // A Gmail message is full of unsubscribe and tracking links; collecting them
  // put five unrelated websites under an inbox answer.
  for (const name of ["gmail_search", "gmail_read", "calendar_list_events", "calendar_free_slots"]) {
    assert.equal(PRIVATE_EVIDENCE_TOOLS.has(name), true, name);
  }
  // A lookup that returns real pages still cites them.
  for (const name of ["research", "web_search", "cloudflare", "github_search"]) {
    assert.equal(PRIVATE_EVIDENCE_TOOLS.has(name), false, name);
  }
  // Evidence gathered from the model's own rounds only accumulates for web tools.
  assert.equal(WEB_SOURCE_TOOLS.has("web_search"), true);
  assert.equal(WEB_SOURCE_TOOLS.has("gmail_search"), false);
});
