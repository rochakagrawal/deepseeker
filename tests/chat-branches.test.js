import assert from "node:assert/strict";
import test from "node:test";
import { appendBranch, getVisibleMessages, selectVersion } from "../webapp/src/services/chat/branches.ts";

test("editing an earlier turn keeps its original reply and supports switching back", () => {
  const messages = ["first", "reply", "second", "old answer"].map((id) => ({ id }));
  const edited = appendBranch({ messages }, "reply", [{ id: "edited" }, { id: "new answer" }]);
  const visibleIds = (session) => getVisibleMessages(session).map(({ id }) => id);
  assert.deepEqual(visibleIds(edited), ["first", "reply", "edited", "new answer"]);
  const restored = selectVersion(edited, "second");
  assert.deepEqual(visibleIds(restored), ["first", "reply", "second", "old answer"]);
  assert.deepEqual(visibleIds(selectVersion(restored, "edited")), visibleIds(edited));
});
