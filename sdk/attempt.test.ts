import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Room, RoomEvent } from "livekit-client";
import { observeRoom, replayPending, type Scope } from "./index";
import type { Item, QueueStore } from "./outbox";

test("pre-SID failure survives a restart with no grant or raw error on disk", async (t) => {
  const pending = new Map<string, Item>();
  const store: QueueStore = {
    read: async () => [...pending.values()],
    update: async (_, put, remove) => {
      for (const row of put) pending.set(row.id, row);
      for (const id of remove) pending.delete(id);
    },
  };
  const options = {
    endpoint: "https://unreachable.invalid",
    attemptEndpoint: "https://ingress.invalid",
    offline: { namespace: "alice", store },
    platform: "rn",
    token: async (scope: Scope) => {
      assert.deepEqual(scope, {
        room: "",
        peer: "",
        joinId: "replay-attempt",
        purpose: "attempt",
      });
      return "private-grant";
    },
  };
  let online = false;
  const delivered: Item[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, req: RequestInit) => {
    assert.equal(url, "https://ingress.invalid/api/ingest");
    if (!online) throw Error("offline");
    delivered.push(...JSON.parse(String(req.body)));
    return new Response(null, { status: 204 });
  });
  const h = observeRoom(new Room(), {
    ...options,
    joinId: "replay-attempt",
    reportJoinAttempts: true,
  });
  h.joinFailed("timeout");
  h.joinFailed("offline");
  await h.stop();
  assert.equal(pending.size, 2);
  assert.ok(!JSON.stringify([...pending.values()]).includes("private-grant"));
  online = true;
  await replayPending(options);
  assert.equal(pending.size, 0);
  // IndexedDB uses the record key to break same-millisecond ties.
  assert.deepEqual(
    delivered.map((e) => e.source).sort(),
    ["failed", "started"],
  );
  assert.equal(delivered.find((e) => e.source === "failed")?.reason, "timeout");
  assert.ok(
    delivered.every((e) => e.room === "" && !e.peer && e.platform === "rn"),
  );
});

test("a connected join switches to a room-scoped token without reporting a cancellation", async (t) => {
  const room = new Room();
  Object.defineProperty(room.localParticipant, "sid", { value: "PA_local" });
  room.getSid = async () => "RM_live";
  const rows: Item[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, req: RequestInit) => {
    const data: Item[] = JSON.parse(String(req.body));
    for (const row of data) {
      assert.equal(
        (req.headers as Record<string, string>).Authorization,
        row.kind === "joinAttempt" ? "Bearer attempt" : "Bearer room",
      );
    }
    rows.push(...data);
    return new Response(null, { status: 204 });
  });
  const h = observeRoom(room, {
    endpoint: "https://collector.invalid",
    joinId: "success-id",
    reportJoinAttempts: true,
    token: async (s) => s.purpose || "room",
  });
  room.emit(RoomEvent.Connected);
  await new Promise((r) => setTimeout(r, 10));
  h.joinFailed("transport");
  await h.stop();
  assert.deepEqual(
    rows.filter((e) => e.kind === "joinAttempt").map((e) => e.source),
    ["started", "connected"],
  );
  assert.ok(
    rows.some(
      (e) =>
        e.kind === "connected" && e.room === "RM_live" && e.peer === "PA_local",
    ),
  );
});

test("stopping an unfinished join records cancellation and rejects invalid attempt IDs", async (t) => {
  const rows: Item[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, req: RequestInit) => {
    rows.push(...JSON.parse(String(req.body)));
    return new Response(null, { status: 204 });
  });
  const opts = {
    endpoint: "https://collector.invalid",
    joinId: "cancelled-id",
    reportJoinAttempts: true,
    token: async () => "token",
  };
  await observeRoom(new Room(), opts).stop();
  assert.deepEqual(
    rows.map((e) => e.source),
    ["started", "cancelled"],
  );
  assert.throws(() => observeRoom(new Room(), { ...opts, joinId: "short" }));
});
