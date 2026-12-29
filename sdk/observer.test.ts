import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Room, RoomEvent } from "livekit-client";
import { observeRoom, delta } from "./index";

test("only the local display name is captured with explicit opt-in", async (t) => {
  const room = new Room();
  Object.defineProperty(room.localParticipant, "sid", { value: "PA_self" });
  Object.defineProperty(room.localParticipant, "name", { value: "Guest A" });
  room.getSid = async () => "RM";
  const rows: { kind: string; peerName?: string }[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, o: RequestInit) => {
    rows.push(...JSON.parse(o.body as string));
    return new Response(null, { status: 204 });
  });
  for (const enabled of [false, true]) {
    const obs = observeRoom(room, {
      endpoint: "http://localhost",
      joinId: "test-" + enabled,
      token: async () => "test",
      ...(enabled ? { includeParticipantName: true } : {}),
    });
    try {
      room.emit(RoomEvent.Connected);
      await new Promise((r) => setTimeout(r, 0));
      room.emit(
        RoomEvent.ParticipantNameChanged,
        "Other",
        {} as typeof room.localParticipant,
      );
      room.emit(
        RoomEvent.ParticipantNameChanged,
        "Guest B",
        room.localParticipant,
      );
    } finally {
      await obs.stop();
    }
  }
  assert.deepEqual(
    rows.map((e) => [e.kind, e.peerName]),
    [
      ["connected", undefined],
      ["deliveryStatus", undefined],
      ["deliveryStatus", undefined],
      ["connected", "Guest A"],
      ["deliveryStatus", undefined],
      ["participantNameChanged", "Guest B"],
      ["deliveryStatus", undefined],
    ],
  );
  await room.disconnect();
});
test("incremental RTP stats reset safely", () => {
  const a = { bytes: 10, lost: 1, packets: 9, timestamp: 1, nacks: 0, pli: 0 };
  const b = { ...a, bytes: 200, timestamp: 5001, packets: 50 };
  assert.equal(delta(a, b)?.bytes, 190);
  assert.equal(delta(b, a), undefined);
  assert.equal(delta(b, { ...a, timestamp: 5555 }), undefined);
  assert.equal(delta(a, a), undefined);
});
test("diagnostics share capped polling and leave capacity for the other tracks", async (t) => {
  const room = new Room();
  Object.defineProperty(room.localParticipant, "sid", { value: "PA" });
  room.getSid = async () => "RM";
  const calls = [0, 0, 0, 0],
    inspected: string[][] = [];
  const pubs = new Map(
    calls.map((_, i) => [
      "TR" + i,
      {
        trackSid: "TR" + i,
        track: {
          getRTCStatsReport: async () => {
            calls[i]++;
            return new Map();
          },
        },
      },
    ]),
  );
  Object.defineProperty(room.localParticipant, "trackPublications", {
    value: pubs,
  });
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 204 }),
  );
  const obs = observeRoom(room, {
    joinId: "a",
    endpoint: "http://localhost",
    maxTracks: 2,
    token: async () => "test",
    diagnostics: () => ({
      collect: async (rows) => {
        inspected.push(rows.map((r) => r.sid));
      },
      close: () => {},
    }),
  });
  try {
    room.emit(RoomEvent.Connected);
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 3; i++) await obs.sample();
    assert.deepEqual(calls, [3, 1, 1, 1]);
    assert.deepEqual(inspected, [["TR0"], ["TR0"], ["TR0"]]);
  } finally {
    await obs.stop();
    pubs.clear();
    await room.disconnect();
  }
});
test("recover, retry without losing a row, rotate participant token and detach", async (t) => {
  const room = new Room();
  const ids: string[] = [],
    batches: any[][] = [];
  Object.defineProperty(room.localParticipant, "sid", {
    value: "PA_1",
    configurable: true,
  });
  room.getSid = async () => "RM_1";
  let offline = true;
  t.mock.method(globalThis, "fetch", async (_: string, o: RequestInit) => {
    if (offline) throw Error("offline");
    batches.push(JSON.parse(o.body as string));
    return new Response(null, { status: 204 });
  });
  const obs = observeRoom(room, {
    endpoint: "http://localhost",
    joinId: "join1",
    token: async (s) => {
      ids.push(s.peer);
      return "scoped";
    },
  });
  t.after(async () => {
    await obs.stop();
    await room.disconnect();
  });
  room.emit(RoomEvent.Connected);
  await new Promise((r) => setTimeout(r, 0));
  room.emit(RoomEvent.SignalReconnecting);
  room.emit(RoomEvent.Reconnecting);
  assert.equal(obs.status().pending, 4);
  Object.defineProperty(room.localParticipant, "sid", { value: "PA_2" });
  offline = false;
  room.emit(RoomEvent.Reconnected);
  await obs.flush();
  assert.deepEqual(ids, ["PA_1", "PA_2"]);
  assert.equal(batches[0][1].kind, "deliveryStatus");
  assert.match(batches[0][1].reason, /^v1\/1\/0\/0\/0\/\d+$/);
  assert.equal(batches[0][2].reason, batches[0][3].reason);
  assert.equal(batches[1][0].kind, "reconnected");
  assert.equal(batches[1][1].source, "recovery");
  assert.match(batches[1][1].reason, /^v1\/5\/0\/0\/1\/\d+$/);
  assert.equal(obs.status().pending, 0);
  await obs.stop();
  room.emit(RoomEvent.Reconnecting);
  assert.equal(obs.status().pending, 0);
});
