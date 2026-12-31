import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Room, RoomEvent } from "livekit-client";
import { observeRoom, type PlaybackEvent } from "./index";
import type { Item } from "./outbox";

test("playback reports stay within a connected protected admission", async (t) => {
  const room = new Room();
  Object.defineProperty(room.localParticipant, "sid", { value: "PA_local" });
  room.getSid = async () => "RM_live";
  const rows: Item[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, req: RequestInit) => {
    rows.push(...JSON.parse(String(req.body)));
    return new Response(null, { status: 204 });
  });
  const setup = (joinId: string) =>
    observeRoom(room, {
      endpoint: "https://collector.invalid",
      joinId,
      token: async () => "grant",
    });
  const h = setup("md1_" + "a".repeat(22) + "_B_" + "b".repeat(32));
  const normal = setup("standard-session");
  const state: PlaybackEvent = {
    type: "state",
    state: "degraded",
    maxFrameGapMs: 101.8,
  };
  assert.equal(h.playback(state), false);
  room.emit(RoomEvent.Connected);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(normal.playback(state), false);
  assert.equal(
    h.playback({ type: "selection", media: "video", path: "C" }),
    false,
  );
  assert.equal(
    h.playback({ type: "switch", media: "audio", path: "C" }),
    false,
  );
  assert.equal(
    h.playback({ type: "concealment", durationMs: 150, path: "C" }),
    false,
  );
  assert.equal(h.playback({ ...state, maxFrameGapMs: NaN }), false);
  assert.equal(
    h.playback({
      type: "switch",
      media: "video",
      path: "broken",
    } as unknown as PlaybackEvent),
    false,
  );
  assert.ok(
    h.playback({
      ...state,
      peer: "PA_other",
      track: "private",
    } as PlaybackEvent),
  );
  assert.ok(h.playback({ type: "switch", media: "audio", path: "B" }));
  assert.ok(h.playback({ type: "selection", media: "video", path: "mixed" }));
  assert.ok(
    h.playback({
      type: "selection",
      media: "audio",
      path: "A",
      checkpoint: true,
    }),
  );
  assert.equal(
    h.playback({
      type: "selection",
      media: "video",
      path: "other",
    } as unknown as PlaybackEvent),
    false,
  );
  assert.equal(
    h.playback({
      type: "selection",
      media: "audio",
      path: "B",
      checkpoint: 1,
    } as unknown as PlaybackEvent),
    false,
  );
  assert.ok(h.playback({ type: "state", state: "restored" }));
  const recovered = {
    type: "state" as const,
    state: "restored" as const,
    maxFrameGapMs: 168,
    recoveryMs: 18500,
  };
  assert.equal(h.playback({ ...recovered, state: "degraded" }), false);
  for (const recoveryMs of [0, -1, 1.1, Infinity, NaN, 86400001])
    assert.equal(h.playback({ ...recovered, recoveryMs }), false);
  assert.ok(h.playback(recovered));
  assert.ok(
    h.playback({ type: "state", state: "checkpoint", maxFrameGapMs: 118 }),
  );
  const gap: PlaybackEvent = {
    type: "gap",
    evidence: "input-gap",
    durationMs: 665,
  };
  for (const durationMs of [449, 450.2, 86400001, NaN, Infinity])
    assert.equal(h.playback({ ...gap, durationMs }), false);
  assert.equal(
    h.playback({ ...gap, evidence: "unknown" } as unknown as PlaybackEvent),
    false,
  );
  assert.equal(normal.playback(gap), false);
  assert.ok(
    h.playback({
      ...gap,
      peer: "PA_private",
      track: "secret",
    } as PlaybackEvent),
  );
  assert.ok(h.playback({ ...gap, durationMs: 450, evidence: "background" }));
  const concealed = {
    type: "concealment" as const,
    path: "A" as const,
    durationMs: 127,
  };
  assert.equal(normal.playback(concealed), false);
  for (const durationMs of [99, 100.5, 1501, NaN, Infinity])
    assert.equal(h.playback({ ...concealed, durationMs }), false);
  assert.equal(
    h.playback({ ...concealed, path: "other" } as unknown as PlaybackEvent),
    false,
  );
  assert.ok(h.playback({ ...concealed, track: "private" } as PlaybackEvent));
  assert.ok(h.playback({ ...concealed, path: "B", durationMs: 100 }));
  await Promise.all([normal.stop(), h.stop()]);
  assert.equal(h.playback(state), false);
  const sent = rows.filter((r) => r.kind.startsWith("playback"));
  assert.ok(
    sent.every(
      (s) => s.room === "RM_live" && s.peer === "PA_local" && !("track" in s),
    ),
  );
  assert.deepEqual(
    sent.map((s) => [s.kind, s.source, s.reason, s.duration]),
    [
      ["playbackState", "video", "degraded", 102],
      ["playbackSwitch", "audio", "B", undefined],
      ["playbackSelection", "video", "mixed", undefined],
      ["playbackSelectionSample", "audio", "A", undefined],
      ["playbackState", "audio", "restored", undefined],
      ["playbackState", "video", "restored", 168],
      ["playbackRecovery", undefined, "restored", 18500],
      ["playbackState", "video", "checkpoint", 118],
      ["playbackLongGap", "video", "input-gap", 665],
      ["playbackLongGap", "video", "background", 450],
      ["playbackConcealment", "audio", "A", 127],
      ["playbackConcealment", "audio", "B", 100],
    ],
  );
});
