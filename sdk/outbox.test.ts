import { strict as assert } from "node:assert";
import { test } from "node:test";
import { asyncStorageQueue, outbox, replayPending, type Item } from "./outbox";
function fixture(capacity = 8) {
  const disk = new Map<string, string>();
  const store = asyncStorageQueue({
    getAllKeys: async () => [...disk.keys()],
    multiSet: async (entries) => {
      for (const [k, v] of entries) disk.set(k, v);
    },
    multiGet: async (keys) => keys.map((k) => [k, disk.get(k)!] as const),
    multiRemove: async (keys) => {
      for (const k of keys) disk.delete(k);
    },
  });
  const opts = {
    endpoint: "https://collector",
    offline: { namespace: "account", store, capacity },
    token: async () => "private-token",
  };
  return { disk, opts };
}
const item = (id: string, kind = "network", peer = "A"): Item => ({
  id,
  kind,
  at: Date.now(),
  room: "R",
  peer,
  joinId: "j" + peer,
  origin: "client",
  platform: "android",
  version: "test",
});
const ok = () => new Response(null, { status: 204 });
test("clock estimates exclude durable writes and unrelated or inconsistent acknowledgements", async (t) => {
  let now = 10000;
  t.mock.method(Date, "now", () => now);
  const times: number[][] = [];
  const box = outbox(fixture().opts, (...args) => times.push(args));
  let start = 11010, end = 11210;
  t.mock.method(globalThis, "fetch", async () => {
    now += 220;
    const headers = new Headers({ "X-Observer-Time": String(end) });
    if (start) headers.set("X-Observer-Received", String(start));
    return new Response(null, { status: 204, headers });
  });
  box.add(item("1"));
  await box.flush();
  assert.deepEqual(times, [[11210, 10200, 10220]]);
  start = 12000;
  box.add(item("2"));
  await box.flush();
  start = 1;
  box.add(item("3"));
  await box.flush();
  start = 0;
  box.add({ ...item("4", "joinAttempt"), room: "", peer: "" });
  await box.flush();
  assert.equal(times.length, 1);
  end = 12000;
  box.add(item("5"));
  await box.flush();
  assert.deepEqual(times[1], [12000, 10880, 11100]);
  assert.equal(box.status().pending, 0);
});
test("durable append before POST, rotation, invalid record isolation and independent scopes", async (t) => {
  const { disk, opts } = fixture();
  let count = 0;
  const accepted: string[] = [];
  const box = outbox({ ...opts, token: async () => "private-token" + ++count });
  t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
    assert.doesNotMatch(JSON.stringify([...disk]), /private-token/);
    const batch: Item[] = JSON.parse(String(init.body));
    for (const x of batch)
      assert.ok([...disk.values()].includes(JSON.stringify(x)));
    if (batch[0].peer === "B") return new Response(null, { status: 403 });
    if (count === 1) return new Response(null, { status: 401 });
    const index = batch.findIndex((x) => x.id === "bad");
    if (index >= 0)
      return new Response("invalid record at index " + index + "\n", {
        status: 400,
      });
    accepted.push(...batch.map((x) => x.id));
    return ok();
  });
  box.add(item("a"));
  box.add(item("bad"));
  box.add(item("b"));
  box.add(item("c", "network", "B"));
  box.add(item("d", "network", "C"));
  await box.flush();
  assert.deepEqual(accepted, ["a", "b", "d"]);
  assert.equal(count, 5);
  assert.equal(box.status().pending, 1);
  assert.equal(box.status().dropped, 1);
  assert.equal(disk.size, 1);
  assert.ok(box.status().retryAt > Date.now());
});
test("RN storage replay without another join, lost ACK, TTL, capacity, scope isolation", async (t) => {
  const { disk, opts } = fixture(3);
  const box = outbox(opts);
  const old = { ...item("old"), at: Date.now() - 8 * 86400000 };
  box.add(old);
  box.add(item("a", "reconnecting"));
  box.add(item("b", "sample"));
  box.add(item("c", "sample"));
  box.add(item("d", "reconnected"));
  await box.persist();
  assert.equal(box.status().dropped, 2);
  assert.equal(disk.size, 3);
  const attempts: Item[][] = [];
  t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
    attempts.push(JSON.parse(String(init.body)));
    if (attempts.length === 1) throw Error("lost ACK");
    if (attempts.length === 2)
      return new Response("login page", { status: 200 });
    return ok();
  });
  await box.flush();
  const other = await replayPending({
    ...opts,
    offline: { ...opts.offline, namespace: "other" },
  });
  assert.equal(other.pending, 0);
  assert.equal((await replayPending(opts)).pending, 3);
  assert.equal((await replayPending(opts)).pending, 0);
  assert.equal(disk.size, 0);
  assert.deepEqual(
    attempts[0].map((x) => x.id),
    ["a", "c", "d"],
  );
  assert.deepEqual(attempts[0], attempts[2]);
});
test("storage unavailable still delivers memory records", async (t) => {
  const { opts } = fixture();
  opts.offline.store.update = async () => {
    throw Error("quota");
  };
  const box = outbox(opts);
  t.mock.method(globalThis, "fetch", async () => ok());
  box.add(item("1"));
  await box.flush();
  assert.equal(box.status().pending, 0);
  assert.ok(box.status().storageErrors > 0);
});
