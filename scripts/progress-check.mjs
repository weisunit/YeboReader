import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { ProgressSyncer } from "../lib/client/progress-sync.ts";

const storage = new Map();
const writes = [];
const states = [];
const syncer = (revision = null) => new ProgressSyncer("sample", revision, (s) => states.push(s));

beforeEach(() => {
  storage.clear();
  states.length = writes.length = 0;
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  globalThis.fetch = async (_, options) => {
    writes.push(JSON.parse(options.body));
    return Response.json({ revision: writes.at(-1).revision });
  };
});

test("leaving immediately sends one last update and removes listeners", async () => {
  const reader = syncer();
  reader.start();
  reader.update({ page: 3 }, 0.4, "第三页");
  assert.equal(storage.size, 1);
  reader.dispose();
  window.dispatchEvent(new Event("pagehide"));
  await reader.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].locator.page, 3);
  assert.equal(storage.size, 0);
});

test("offline progress survives a reopen without overwriting newer cloud data", async () => {
  const reader = syncer();
  reader.start();
  reader.update({ page: 4 }, 0.6, "第四页");
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await reader.flush();
  assert.equal(states.at(-1), "offline");
  reader.dispose();
  const resumed = syncer();
  assert.deepEqual(resumed.start(), { page: 4 });
  resumed.dispose();
  const newer = syncer(crypto.randomUUID());
  assert.equal(newer.start(), undefined);
  newer.dispose();
});

test("updates while saving use the acknowledged revision", async () => {
  const reader = syncer();
  reader.start();
  reader.update({ page: 2 }, 0.2, "2");
  const first = reader.flush();
  reader.update({ page: 3 }, 0.4, "3");
  await Promise.all([first, reader.flush()]);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].base, writes[0].revision);
  assert.equal(writes[1].locator.page, 3);
  reader.dispose();
});

test("a stale tab stops sending on conflict", async () => {
  const reader = syncer();
  reader.start();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 409 });
  };
  reader.update({ page: 4 }, 0.6, "4");
  await reader.flush();
  reader.update({ page: 5 }, 1, "5");
  await reader.flush();
  reader.dispose();
  assert.equal(states.at(-1), "conflict");
  assert.equal(calls, 1);
});

test("unchanged positions keep the server revision for the next save", async () => {
  const revision = crypto.randomUUID();
  const reader = syncer(revision);
  reader.start();
  globalThis.fetch = async (_, options) => {
    writes.push(JSON.parse(options.body));
    return Response.json({ revision });
  };
  reader.update({ page: 2 }, 0.2, "2");
  await reader.flush();
  reader.update({ page: 3 }, 0.4, "3");
  await reader.flush();
  assert.equal(writes[1].base, revision);
  reader.dispose();
});

test("downloaded books retain the last acknowledged position for offline startup", async () => {
  storage.set("readers:synced:sample", "null");
  const reader = syncer();
  reader.start();
  reader.update({ page: 7 }, 0.7, "7");
  await reader.flush();
  reader.dispose();
  assert.deepEqual(JSON.parse(storage.get("readers:synced:sample")), {
    locator: { page: 7 }, percent: 0.7, revision: writes[0].revision,
  });
  assert.equal(storage.has("readers:pending:sample"), false);
});
