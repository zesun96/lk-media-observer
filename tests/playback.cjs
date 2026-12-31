// Exercise the real collector and dashboard with local synthetic counters.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { chromium } = require("../../client-sdk-js/node_modules/playwright");
const { build } = require("esbuild");

async function main(triple) {
  const exe = path.resolve(process.argv[2] || "bin/observer");
  const dist = path.resolve("dist");
  await fs.access(exe);
  await fs.access(path.join(dist, "index.html"));
  const sdk = await build({
    stdin: {
      contents:
        'export {Room, RoomEvent} from "livekit-client"; export {observeRoom} from "./sdk/index";',
      resolveDir: process.cwd(),
    },
    platform: "browser",
    bundle: true,
    write: false,
    format: "iife",
    globalName: "TestPlayback",
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "observer-playback-"));
  const file = path.join(dir, "journal.jsonl");
  const address = require("node:net").createServer();
  address.listen(0, "127.0.0.1");
  await once(address, "listening");
  const { port } = address.address();
  await new Promise((resolve) => address.close(resolve));
  const url = "http://127.0.0.1:" + port;
  const key = randomBytes(32).toString("hex");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(OBSERVER_|LIVEKIT_|CLICKHOUSE_)/i.test(k),
    ),
  );
  const server = spawn(exe, ["-addr", "127.0.0.1:" + port], {
    cwd: dir,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...env,
      OBSERVER_WEB: dist,
      OBSERVER_INGEST_KEY: key,
      OBSERVER_FILE: file,
    },
  });
  const exited = once(server, "exit");
  let browser;
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal(server.exitCode, null, "test collector terminated");
      if (
        await fetch(url + "/healthz")
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await pause(75);
    }
    assert.equal(server.exitCode, null);
    const names = triple ? ["A", "B", "C"] : ["A", "B"];
    const data = names.map((leg) => ({
      kind: "roomStarted",
      origin: "sfu",
      at: Date.now(),
      name: "lm-p-playback",
      room: "RM_" + leg,
    }));
    const reply = await fetch(url + "/api/ingest", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
      redirect: "error",
    });
    assert.equal(reply.status, 204);
    browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--mute-audio", "--use-fake-device-for-media-stream"],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.route("**/*", (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== url) return route.abort();
      if (request.url() === url + "/api/ingest")
        return route.continue({
          headers: { ...request.headers(), authorization: "Bearer " + key },
        });
      return route.continue();
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    await page.goto(url);
    await page.addScriptTag({ content: sdk.outputFiles[0].text });
    const accepted = await page.evaluate(async (names) => {
      const triple = names.length === 3;
      const { Room, RoomEvent, observeRoom } = TestPlayback;
      const outcomes = [];
      for (const leg of names) {
        const room = new Room();
        room.getSid = async () => "RM_" + leg;
        Object.defineProperty(room.localParticipant, "sid", {
          value: "PA_" + leg,
        });
        const h = observeRoom(room, {
          joinId:
            (triple ? "md3_" : "md1_") +
            "q".repeat(22) +
            "_" +
            leg +
            "_" +
            "1".repeat(32),
          endpoint: location.origin,
          token: async () => "test",
        });
        room.emit(RoomEvent.Connected);
        await new Promise((resolve) => setTimeout(resolve, 50));
        outcomes.push(
          h.playback({
            type: "concealment",
            path: leg === "C" ? "C" : leg === "A" ? "B" : "A",
            durationMs: leg === "A" ? 137 : 247,
          }),
        );
        if (triple && leg === "A") {
          // The path carrying the report can differ from what played.
          for (const media of ["video", "audio"]) {
            if (!h.playback({ type: "selection", path: "C", media }))
              throw Error("C selection");
          }
          if (
            !h.playback({
              type: "state",
              state: "restored",
              maxFrameGapMs: 92,
              recoveryMs: 14500,
            })
          )
            throw Error("recovery");
        }
        await h.stop();
      }
      return outcomes;
    }, names);
    assert.deepEqual(
      accepted,
      names.map(() => true),
    );
    const report = await (await fetch(url + "/api/report")).json();
    const p = report.Meetings[0].Playback;
    assert.equal(p.Viewers, 1);
    const m = report.Meetings[0];
    assert.equal(report.Meetings.length, 1);
    assert.equal(m.Admissions, 1);
    assert.equal(m.ExpectedPaths, names.length);
    assert.equal(m.Tripled, triple ? 1 : 0);
    assert.deepEqual(p.Concealment, {
      A: 1,
      B: 1,
      ...(triple && { C: 1 }),
      MaxMs: 247,
    });
    assert.equal(p.MaxFrameGapMs, triple ? 92 : 0);
    if (triple) {
      assert.equal(p.VideoPaths.C, 1);
      assert.equal(p.AudioPaths.C, 1);
      assert.equal(p.Recovery.MaxMs, 14500);
    }
    for (const lang of ["en", "zh-CN"]) {
      await page.goto(url + "/?lang=" + lang);
      const panel = page.getByTestId("playback-concealment");
      const detail = await panel.innerText();
      assert.match(
        detail,
        lang === "en" ? /audio concealment/ : /音频丢包补偿/,
      );
      assert.match(detail, /247/);
      assert.match(detail, /A 1.*B 1/);
      if (triple) {
        const summary = page.getByTestId("dual-meeting");
        const text = await summary.innerText();
        assert.match(text, lang === "en" ? /1 on all three/ : /三路齐全 1/);
        assert.match(text, lang === "en" ? /Video .* C 1/ : /视频 .* C 1/);
        assert.match(text, lang === "en" ? /Audio .* C 1/ : /音频 .* C 1/);
        assert.match(detail, /C 1/);
        assert.match(text, /14500/);
        const c = summary.getByRole("button", { name: /C .*RM_C/ });
        if (await c.isDisabled()) {
          await summary.getByRole("button", { name: /A .*RM_A/ }).click();
          await summary
            .getByRole("button", { name: /A .*RM_A/, disabled: true })
            .waitFor();
        }
        await c.click();
        await summary
          .getByRole("button", { name: /C .*RM_C/, disabled: true })
          .waitFor();
      }
      for (const width of [375, 1440]) {
        await page.setViewportSize({ width, height: 920 });
        assert.ok(
          await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
      }
      await page
        .getByRole("button", {
          name: lang === "en" ? "Event timeline" : "事件时间线",
        })
        .click();
      await page
        .getByText(lang === "en" ? "Audio concealment" : "音频丢包补偿", {
          exact: true,
        })
        .first()
        .waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(
      "Passed SDK ingestion, " +
        names.join("+") +
        ", both languages and viewport widths",
    );
  } finally {
    await browser?.close();
    if (server.exitCode === null) server.kill();
    await exited;
    await fs.unlink(file).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    await fs.rmdir(dir);
  }
}
main(false)
  .then(() => main(true))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
