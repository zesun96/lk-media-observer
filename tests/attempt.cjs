// Run from the repository root after building the UI and Observer.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { buildSync } = require("esbuild");
const { chromium } = require("../../client-sdk-js/node_modules/playwright");

async function main() {
  const script = buildSync({
    stdin: {
      contents: 'import { Room } from "livekit-client"; import { observeRoom, replayPending } from "./sdk/index"; window.suite = { Room, observeRoom, replayPending };',
      resolveDir: process.cwd(),
    },
    platform: "browser",
    bundle: true,
    write: false,
  }).outputFiles[0].text;
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const addr = "127.0.0.1:" + probe.address().port;
  const url = "http://" + addr;
  await new Promise((done) => probe.close(done));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "observer-attempt-"));
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(OBSERVER_|LIVEKIT_|CLICKHOUSE_|LK_MESH_CONFIG)/.test(k)) delete env[k];
  const key = randomBytes(32).toString("hex");
  const child = spawn(
    process.env.TEST_OBSERVER || "bin/observer" + (process.platform === "win32" ? ".exe" : ""),
    ["-addr", addr],
    {
      env: { ...env, OBSERVER_FILE: path.join(dir, "test.jsonl"), OBSERVER_INGEST_KEY: key },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  let browser;
  const closed = once(child, "close");
  let error;
  closed.catch((e) => { error = e; });
  try {
    for (let i = 0; i < 80; i++) {
      if (error) throw error;
      if (child.exitCode != null) throw Error("Test collector exited");
      if (await fetch(url + "/healthz").then((r) => r.ok).catch(() => false)) break;
      await delay(100);
    }
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const id = "test-pre-connect";
    const scopes = [];
    await page.route(url + "/api/test-grant", async (route) => {
      const scope = route.request().postDataJSON();
      scopes.push(scope);
      const res = await fetch(url + "/api/token", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify(scope),
      });
      await route.fulfill({ status: res.status, body: await res.text(), contentType: "application/json" });
    });
    const install = async () => {
      await page.addScriptTag({ content: script });
      await page.evaluate(() => {
        window.options = {
          endpoint: location.origin,
          offline: { namespace: "test-guest" },
          token: async (scope) => {
            const r = await fetch("/api/test-grant", { method: "POST", body: JSON.stringify(scope) });
            if (!r.ok) throw Error("Grant denied");
            return (await r.json()).token;
          },
        };
        window.pending = async () => {
          const request = indexedDB.open("lk-media-observer");
          return new Promise((resolve, reject) => {
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const read = db.transaction("pending").objectStore("pending").getAll();
              read.onerror = () => reject(read.error);
              read.onsuccess = () => resolve(read.result);
              db.close();
            };
          });
        };
      });
    };
    await page.route(url + "/api/ingest", (r) => r.fulfill({ status: 503 }));
    await page.goto(url + "/?lang=en");
    await install();
    const saved = await page.evaluate(async (joinId) => {
      const h = suite.observeRoom(new suite.Room(), { ...options, joinId, reportJoinAttempts: true });
      h.joinFailed("timeout");
      await h.stop();
      return pending();
    }, id);
    assert.deepEqual(saved.map((r) => r.source).sort(), ["failed", "started"]);
    assert.ok(saved.every((r) => r.kind === "joinAttempt" && r.room === "" && r.peer === ""));
    assert.doesNotMatch(JSON.stringify(saved), /token|grant|secret|authorization|error|https?:/i);
    assert.equal((await (await fetch(url + "/api/report")).json()).Attempts ?? null, null);
    await page.unroute(url + "/api/ingest");
    await page.reload();
    await install();
    const replay = await page.evaluate(async () => [await suite.replayPending(options), await pending()]);
    assert.equal(replay[0].pending, 0);
    assert.equal(replay[0].dropped, 0);
    assert.deepEqual(replay[1], []);
    assert.ok(scopes.length >= 2);
    for (const s of scopes) assert.deepEqual(s, { room: "", peer: "", joinId: id, purpose: "attempt" });
    const list = await (await fetch(url + "/api/report")).json();
    assert.equal(list.Rooms?.length || 0, 0);
    assert.equal(list.Attempts.Total, 1);
    assert.equal(list.Attempts.Failed, 1);
    assert.equal(list.Attempts.Recent[0].Reason, "timeout");
    for (const lang of ["en", "zh-CN"]) {
      await page.goto(url + "/?lang=" + lang);
      const panel = page.getByTestId("join-attempts");
      await panel.locator("summary").click();
      assert.match(await panel.innerText(), lang === "en" ? /Join attempts/ : /入会尝试/);
      assert.match(await panel.innerText(), lang === "en" ? /Timeout/ : /超时/);
      await panel.locator("select").selectOption("connected");
      assert.equal(await panel.locator("li").count(), 0);
      await panel.locator("select").selectOption("failed");
      assert.equal(await panel.locator("code").innerText(), id);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    console.log("Chrome: 2 offline IndexedDB events, reload, 1 timed-out attempt, 0 rooms, 0 pending, EN/ZH filters at 390px");
  } finally {
    await browser?.close();
    child.kill();
    await closed.catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
