import { test } from "node:test";
import { strict as assert } from "node:assert";
import { observeRTC } from "./observertc";

test("ObserveRTC detects ICE failure and recovery without exporting the raw report", async () => {
  const rows: any[] = [];
  const detector = observeRTC((kind, item) => rows.push({ kind, ...item }));
  const track = Object.assign(new EventTarget(), {
    kind: "video",
    id: "video1",
    readyState: "live",
  }) as unknown as MediaStreamTrack;
  let timestamp = 1000;
  const tick = (iceState: string) => {
    const report = new Map([
      [
        "ice1",
        {
          id: "ice1",
          type: "transport",
          timestamp: (timestamp += 1000),
          iceState,
          iceLocalUsernameFragment: "do-not-export",
        },
      ],
    ]);
    return detector.collect([
      {
        sid: "TR1",
        track,
        report: report as unknown as RTCStatsReport,
        direction: "down",
      },
    ]);
  };
  try {
    await tick("connected");
    await tick("failed");
    await tick("failed");
    await tick("connected");
    const events = rows.filter((e) => e.reason === "ice-connection-failed");
    assert.deepEqual(
      events.map((e) => e.kind),
      ["observertcIssue", "observertcResolved"],
    );
    assert.equal(events[0].dir, "down");
    assert.ok(events[1].duration >= 0);
    assert.ok(!JSON.stringify(rows).includes("do-not-export"));
  } finally {
    detector.close();
  }
  const count = rows.length;
  await tick("failed");
  assert.equal(rows.length, count);
});
