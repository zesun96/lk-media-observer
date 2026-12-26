import { test } from "node:test";
import assert from "node:assert/strict";
import type { Room } from "livekit-client";
import { recorder } from "./recorder.js";

function fixture() {
  let t = 0,
    loss = 0,
    freeze = 0;
  const report = () =>
    new Map<string, any>([
      [
        "pair",
        {
          type: "candidate-pair",
          availableIncomingBitrate: 300000,
          currentRoundTripTime: 0.12,
          localCandidateId: "private-address",
        },
      ],
      ["transport", { type: "transport", selectedCandidatePairId: "pair" }],
      [
        "media",
        {
          type: "inbound-rtp",
          id: "media",
          ssrc: 123,
          timestamp: t,
          packetsReceived: t / 10,
          bytesReceived: t * 10,
          packetsLost: loss,
          jitter: 0.02,
          totalFreezesDuration: freeze,
          framesDecoded: t / 100,
          jitterBufferDelay: t / 1000,
          jitterBufferEmittedCount: t / 10,
        },
      ],
    ]);
  const track = { getRTCStatsReport: async () => report() };
  const pub = { trackSid: "track", source: "camera", track };
  const participant = { trackPublications: new Map([["a", pub]]) };
  const room = {
    localParticipant: { sid: "client", trackPublications: new Map() },
    remoteParticipants: new Map([["r", participant]]),
  } as unknown as Room;
  const rows: any[] = [];
  const r = recorder(room, { intervalMs: 2000 }, (row) => rows.push(row));
  async function tick(lost = 0, paused = 0) {
    t += 500;
    loss += lost;
    freeze += paused;
    await r.tick();
  }
  return { r, rows, track, tick };
}

test("a trigger saves buffered and subsequent intervals once, without raw stats", async () => {
  const { r, rows, tick } = fixture();
  try {
    r.sync(1050, 900, 1100);
    await tick();
    await tick();
    assert.equal(rows.length, 0);
    await tick(4);
    assert.equal(rows.length, 2);
    r.capture();
    r.capture();
    await tick();
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((x) => x.lost),
      [0, 4, 0],
    );
    assert.ok(
      rows.every(
        (x) =>
          x.bytes === 5000 &&
          x.duration === 500 &&
          x.jitter === 20 &&
          x.rtt === 120,
      ),
    );
    assert.doesNotMatch(
      JSON.stringify(rows),
      /private-address|candidate-pair|ssrc/,
    );
    const d = JSON.parse(rows[1].reason);
    assert.equal(d.clockMs, 50);
    assert.equal(d.uncertaintyMs, 100);
    assert.equal(d.availableKbps, 300);
    assert.equal(d.bufferMs, 10);
    r.reset();
    await tick();
    assert.equal(rows.length, 3);
    await tick();
    assert.equal(rows.length, 4);
  } finally {
    r.close();
  }
  await tick();
  r.capture();
  assert.equal(rows.length, 4);
});
test("a frozen decoder flushes the pre-event buffer even without packet loss", async () => {
  const { r, rows, tick } = fixture();
  try {
    await tick();
    await tick();
    await tick(0, 0.7);
    assert.equal(rows.length, 2);
    assert.equal(JSON.parse(rows[1].reason).freezeMs, 700);
  } finally {
    r.close();
  }
});
test("do not write an in-flight sample across a reconnect", async () => {
  const { r, rows, tick, track } = fixture();
  try {
    await tick();
    const original = track.getRTCStatsReport;
    track.getRTCStatsReport = async () => {
      r.reset();
      return original();
    };
    await tick();
    r.capture();
    assert.equal(rows.length, 0);
  } finally {
    r.close();
  }
});

test("record the active video when a microphone was published first", async () => {
  const seen: string[] = [];
  const publication = (name: string, source: string, isMuted = false) => ({
    trackSid: name,
    source,
    track: {
      isMuted,
      getRTCStatsReport: async () => {
        seen.push(name);
        return new Map();
      },
    },
  });
  const tracks = (names: string[]) =>
    new Map(
      names.map((s, i) => [
        s,
        publication(s, ["microphone", "screen_share", "camera"][i], i === 1),
      ]),
    );
  const room = {
    localParticipant: {
      sid: "test",
      trackPublications: tracks(["local-mic", "muted-screen", "local-camera"]),
    },
    remoteParticipants: new Map([
      [
        "r",
        {
          trackPublications: tracks([
            "remote-mic",
            "paused-screen",
            "remote-camera",
          ]),
        },
      ],
    ]),
  } as unknown as Room;
  const r = recorder(room, { maxTracks: 2 }, () => {});
  try {
    await r.tick();
    assert.deepEqual(seen, ["local-camera", "remote-camera"]);
  } finally {
    r.close();
  }
});

test("a failed track does not hide measurements on other tracks", async () => {
  const errors: unknown[] = [];
  let sampled = false;
  const room = {
    localParticipant: {
      sid: "test",
      trackPublications: new Map([
        [
          "a",
          {
            source: "camera",
            track: {
              getRTCStatsReport: async () => {
                throw Error("no stats");
              },
            },
          },
        ],
      ]),
    },
    remoteParticipants: new Map([
      [
        "r",
        {
          trackPublications: new Map([
            [
              "b",
              {
                source: "camera",
                track: {
                  getRTCStatsReport: async () => {
                    sampled = true;
                    return new Map();
                  },
                },
              },
            ],
          ]),
        },
      ],
    ]),
  } as unknown as Room;
  const r = recorder(
    room,
    {},
    () => {},
    (e) => errors.push(e),
  );
  try {
    await r.tick();
    assert.ok(sampled);
    assert.equal(errors.length, 1);
  } finally {
    r.close();
  }
});
