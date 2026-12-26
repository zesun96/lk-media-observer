// Two real LiveKit Rooms, synthetic canvas video only. No device capture.
const { chromium } = require("../../client-sdk-js/node_modules/playwright");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const api = process.env.OBSERVER_URL;
const jwt = (id) =>
  execFileSync(
    process.argv[2],
    [
      "token",
      "create",
      "--join",
      "--room",
      "observer-browser",
      "--identity",
      id,
      "--valid-for",
      "3m",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)[0];
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await context.exposeFunction("mint", async (s) => {
      const res = await fetch(api + "/api/token", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.OBSERVER_INGEST_KEY },
        body: JSON.stringify(s),
      });
      if (!res.ok) throw Error("mint failed");
      return (await res.json()).token;
    });
    await page.goto(api + "/healthz");
    await page.addScriptTag({
      path: "../client-sdk-js/dist/livekit-client.umd.js",
    });
    const { build } = await import("vite");
    const [sdk] = await build({
      configFile: false,
      logLevel: "error",
      build: {
        write: false,
        lib: {
          entry: "tests/browser-entry.js",
          name: "Observers",
          formats: ["iife"],
        },
        rollupOptions: {
          external: ["livekit-client"],
          output: { globals: { "livekit-client": "LivekitClient" } },
        },
      },
    });
    await page.addScriptTag({ content: sdk.output[0].code });
    const result = await page.evaluate(
      async ([url, a, b]) => {
        const { Room, Track } = window.LivekitClient;
        const pub = new Room(),
          sub = new Room();
        const errors = [];
        const original = window.fetch.bind(window);
        let lost = false,
          first;
        const joins = [crypto.randomUUID(), crypto.randomUUID()];
        window.fetch = async (url, init) => {
          if (String(url).endsWith("/api/ingest")) {
            const rows = JSON.parse(init.body);
            if (rows[0].joinId === joins[1]) {
              if (!lost) {
                lost = true;
                const res = await original(url, init);
                if (res.ok) first = rows[0].id;
              }
              throw Error("simulated missing ACK");
            }
          }
          return original(url, init);
        };
        const watchers = [pub, sub].map((room, i) =>
          Observers.observeRoom(room, {
            trace: Observers.rtcStats,
            offline: { namespace: "browser-" + i },
            diagnostics: Observers.observeRTC,
            endpoint: location.origin,
            joinId: joins[i],
            token: window.mint,
            intervalMs: 1100,
            recorder: { intervalMs: 500 },
            onError: (e) => {
              if (e.message !== "simulated missing ACK") errors.push(e.message);
            },
          }),
        );
        await Promise.all([pub.connect(url, a), sub.connect(url, b)]);
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext("2d");
        let i = 0;
        const timer = setInterval(() => {
          ctx.fillStyle = "hsl(" + (i++ % 360) + ",80%,60%)";
          ctx.fillRect(0, 0, 320, 180);
        }, 70);
        const [track] = canvas.captureStream(12).getVideoTracks();
        await pub.localParticipant.publishTrack(track, {
          source: Track.Source.Camera,
          simulcast: false,
        });
        await new Promise((r) => setTimeout(r, 7200));
        const room = await sub.getSid();
        const peer = sub.localParticipant.sid;
        watchers.forEach((w) => w.capture());
        clearInterval(timer);
        await Promise.all([pub.disconnect(), sub.disconnect()]);
        await watchers[0].stop();
        // Close the page with a committed backlog and no watcher shutdown.
        await watchers[1].persist();
        return {
          room,
          peer,
          errors,
          first,
          joins,
          status: watchers.map((w) => w.status()),
        };
      },
      [process.env.LIVEKIT_URL, jwt("obs-pub"), jwt("obs-sub")],
    );
    assert.deepEqual(result.errors, []);
    assert.ok(result.first && result.status[1].pending > 10);
    assert.equal(result.status[0].pending, 0);
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(api + "/healthz");
    await reopened.addScriptTag({
      path: "../client-sdk-js/dist/livekit-client.umd.js",
    });
    await reopened.addScriptTag({ content: sdk.output[0].code });
    const recovery = await reopened.evaluate(async () => {
      const original = window.fetch.bind(window);
      const sent = [];
      window.fetch = async (url, init) => {
        sent.push(...JSON.parse(init.body));
        return original(url, init);
      };
      const opts = {
        endpoint: location.origin,
        offline: { namespace: "browser-1" },
        token: window.mint,
      };
      await Observers.replayPending({
        ...opts,
        offline: { namespace: "unrelated-account" },
      });
      const unrelated = sent.length;
      const status = await Observers.replayPending(opts);
      const count = sent.length;
      await Observers.replayPending(opts);
      return {
        unrelated,
        status,
        count,
        hidden: sent.filter(
          (x) => x.kind === "visibility" && x.reason === "hidden",
        ).length,
        total: sent.length,
        ids: sent.map((x) => x.id),
      };
    });
    assert.equal(recovery.unrelated, 0);
    // Chrome may persist one final visibilitychange while closing the page.
    assert.equal(recovery.count - recovery.hidden, result.status[1].pending);
    assert.ok(recovery.hidden <= 1);
    assert.equal(recovery.total, recovery.count);
    assert.equal(recovery.status.pending, 0);
    assert.ok(recovery.ids.includes(result.first));
    console.log(
      "IndexedDB cold replay",
      recovery.count,
      "including ACK lost, then empty",
    );
    const data = await (
      await fetch(api + "/api/report?origin=client&room=" + result.room)
    ).json();
    assert.ok(data.Events.every((e) => e.kind !== "networkTrace"));
    const to = Date.now() + 500;
    const path = new URLSearchParams({
      room: result.room,
      peer: result.peer,
      from: String(to - 60000),
      to: String(to),
    });
    const response = await fetch(api + "/api/replay?" + path);
    assert.equal(response.status, 200);
    const trace = await response.json();
    assert.equal(trace.format, "lk-trace-v1");
    const details = trace.rows.filter((e) => e.kind === "networkTrace");
    assert.ok(
      details.length >= 3 && details.every((e) => e.dir === "down" && e.detail),
    );
    assert.ok(details.some((e) => e.packets > 0 && e.duration > 0));
    for (const term of [
      result.peer,
      result.room,
      ...result.joins,
      "candidate:",
      "Bearer ",
    ])
      assert.ok(!JSON.stringify(trace).includes(term));
    if (process.env.OBSERVER_TEST_TRACE)
      require("node:fs").writeFileSync(
        process.env.OBSERVER_TEST_TRACE,
        JSON.stringify(trace),
      );
    console.log(
      "Observer network capture",
      details.length,
      "receiver samples, no identifiers",
    );
    const r = data.Rooms[0];
    console.log(
      "browser",
      r.Clients,
      "clients",
      r.Up,
      "up",
      r.Down,
      "down",
      r.Samples,
      "samples",
    );
    assert.ok(r.Clients === 2 && r.Up > 0 && r.Down > 0);
    assert.equal(data.Events.filter((e) => e.id === result.first).length, 1);
    const traces = data.Events.filter((e) => e.kind.startsWith("rtcstats."));
    const pc = new Map();
    for (const e of traces) {
      if (pc.has(e.source)) assert.equal(pc.get(e.source), e.joinId);
      pc.set(e.source, e.joinId);
      assert.doesNotMatch(
        JSON.stringify(e),
        /candidate:|v=0|a=ice|127\.0\.0\.1|turn:|Bearer /,
      );
    }
    assert.equal(new Set(pc.values()).size, 2);
    assert.ok(
      traces.some(
        (e) =>
          e.kind === "rtcstats.onconnectionstatechange" &&
          e.reason === "connected",
      ),
    );
    assert.ok(traces.some((e) => e.kind === "rtcstats.createOfferOnSuccess"));
    console.log(
      "rtcStats",
      pc.size,
      "connections",
      traces.length,
      "events",
      result.room,
    );
    const scores = data.Events.filter((e) => e.kind === "observertcScore");
    console.log(
      "ObserveRTC",
      scores.map((e) => e.reason),
    );
    assert.equal(new Set(scores.map((e) => e.peer)).size, 2);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
