import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Room, RoomEvent } from "livekit-client";
import { observeRoom } from "./index";
import type { Item } from "./outbox";

test("independent clock records require opt-in and are rate-limited", async (t) => {
  const accepted: Item[] = [];
  const base = Date.now();
  let wall = base;
  let mono = 1000;
  t.mock.method(Date, "now", () => wall);
  t.mock.method(globalThis.performance, "now", () => mono);
  t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
    accepted.push(...JSON.parse(String(init.body)));
    const received = wall + 1500 + 9;
    wall += 218;
    return new Response(null, { status: 204, headers: {
      "X-Observer-Time": String(received + 200),
      "X-Observer-Received": String(received),
    } });
  });
  for (const enabled of [false, true]) {
    const room = new Room();
    Object.defineProperty(room.localParticipant, "sid", { value: "PA_me" });
    room.getSid = async () => "RM_test";
    const h = observeRoom(room, {
      joinId: "test-clock-" + enabled,
      endpoint: "https://collector.invalid",
      token: async () => "test-only",
      ...(enabled ? { reportClockSync: true } : {}),
    });
    room.emit(RoomEvent.Connected);
    await new Promise((r) => setTimeout(r, 5));
    await h.flush();
    await h.flush();
    h.context("network", "wifi");
    mono += 5100;
    wall += 5100;
    await h.flush();
    await h.stop();
    assert.equal(h.status().pending, 0);
  }
  const records = accepted.filter((e) => e.kind === "clockSync");
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.joinId === "test-clock-true" && r.reason === "1500" && r.duration === 9));
});
