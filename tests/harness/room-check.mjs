// The Durable Object's frame log across a retried alarm and a finished turn.
const { TurnRoom } = await import("../../src/index.js");

const storage = new Map();
const state = {
  storage: {
    async get(key) {
      return storage.get(key);
    },
    async put(key, value) {
      storage.set(key, value);
    },
    async delete(key) {
      storage.delete(key);
    },
  },
  async setAlarm() {},
  waitUntil(promise) {
    void promise;
  },
};

storage.set("log:count", 3);
storage.set("log:0", "frame-0\n\n");
storage.set("log:1", "frame-1\n\n");
storage.set("log:2", "frame-2\n\n");

// The same instance, after a step wrote two frames and then died before
// committing them: the retry must start from the committed three.
const room = new TurnRoom(state, {});
room.lines = ["frame-0\n\n", "frame-1\n\n", "frame-2\n\n", "half-a", "half-b"];
room.bytes = room.lines.reduce((sum, line) => sum + line.length, 0);
await room.restoreFrames();
console.log(`after-retry=${room.lines.length}`);

// A fresh instance that never saw the turn: the frames come back from storage.
const fresh = new TurnRoom(state, {});
await fresh.restoreFrames();
console.log(`hydrated=${fresh.lines.length}`);

// A finished turn frees them.
await fresh.clearFrames();
console.log(`cleared=${storage.has("log:count") ? "no" : "yes"}`);

// A body larger than one storage value survives the round trip, then is freed.
const big = "x".repeat(140_000);
await fresh.saveRequestBody(big);
const loaded = await fresh.loadRequestBody();
console.log(`body-roundtrip=${loaded.length === big.length && loaded === big}`);
await fresh.clearRequestBody();
console.log(`body-cleared=${storage.has("body:count") ? "no" : "yes"}`);
