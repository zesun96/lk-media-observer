// Exercise the real browser outbox and an isolated collector with synthetic rows.
// No LiveKit participant joins or host network changes are involved.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("../../client-sdk-js/node_modules/playwright");

const root = path.resolve(__dirname, "..");
const peers = 600;
const windows = 12;
const tracks = 4;
const perPeer = windows * tracks + 2;
const lostAcks = 30;

async function localPort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function test() {
  const binary = process.platform === "win32" ? "observer.exe" : "observer";
  const exe = path.join(root, "bin", binary);
  const web = path.join(root, "sdk", "dist");
  fs.accessSync(exe);
  fs.accessSync(path.join(web, "outbox.js"));
  const endpoint = "http://127.0.0.1:" + (await localPort());
  const key = randomUUID();
  const id = randomUUID();
  const tmp = path.join(root, ".tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const records = path.join(tmp, "offline-" + id + ".jsonl");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(OBSERVER_|CLICKHOUSE_|LIVEKIT_)/i.test(name),
    ),
  );
  const collector = spawn(exe, ["-addr", new URL(endpoint).host], {
    env: {
      ...env,
      OBSERVER_WEB: web,
      OBSERVER_FILE: records,
      OBSERVER_INGEST_KEY: key,
    },
    stdio: "ignore",
    windowsHide: true,
  });
  let browser;
  const closed = new Promise((resolve) => collector.once("close", resolve));
  try {
    await once(collector, "spawn");
    for (let i = 0; ; i++) {
      if (collector.exitCode !== null || i === 100)
        throw Error("Collector startup failed");
      const response = await fetch(endpoint + "/healthz").catch(() => null);
      if (response?.ok && !(await response.json()).demo) break;
      await delay(50);
    }
    const scopes = Array.from({ length: peers }, (_, i) => ({
      room: "RM_" + Math.floor(i / 2),
      peer: "PA_" + i,
      joinId: id + "-" + i,
    }));
    const tokens = [];
    for (const scope of scopes) {
      const response = await fetch(endpoint + "/api/token", {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(scope),
      });
      assert.equal(response.status, 200);
      tokens.push((await response.json()).token);
    }
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    await page.goto(endpoint + "/");
    const start = Date.now() - 65000;
    const saved = await page.evaluate(
      async ({ scopes, start, windows, tracks }) => {
        const { outbox } = await import("/outbox.js");
        const pending = await Promise.all(
          scopes.map(async (scope) => {
            const box = outbox({
              endpoint: location.origin,
              offline: { namespace: scope.joinId },
              token: async () => {
                throw Error("Offline");
              },
            });
            const add = (n, fields) =>
              box.add({
                ...scope,
                origin: "client",
                platform: "web",
                version: "synthetic",
                id: scope.joinId + "/" + n,
                ...fields,
              });
            add(0, { kind: "signalReconnecting", at: start });
            for (let j = 0; j < windows * tracks; j++) {
              add(j + 1, {
                at: start + (1 + Math.floor(j / tracks)) * 5000,
                kind: "sample",
                track: "TR_" + (j % tracks),
                dir: j % 2 ? "up" : "down",
                duration: 5000,
                packets: 100,
                bytes: 10000,
              });
            }
            add(1 + windows * tracks, {
              kind: "reconnected",
              at: start + 61000,
              duration: 61000,
            });
            await box.persist();
            await box.flush();
            const status = box.status();
            if (status.failures !== 1 || status.dropped || status.storageErrors)
              throw Error("Unexpected offline status");
            return status.pending;
          }),
        );
        return pending.reduce((a, b) => a + b, 0);
      },
      { scopes, start, windows, tracks },
    );
    assert.equal(saved, peers * perPeer);
    await page.reload();
    async function replay(missed) {
      return page.evaluate(
        async ({ scopes, tokens, missed }) => {
          const { replayPending } = await import("/outbox.js");
          const send = window.fetch;
          let withheld = 0,
            pending = 0;
          window.fetch = async (...args) => {
            const response = await send(...args);
            if (response.status === 204 && withheld < missed) {
              withheld++;
              throw Error("Simulated missing acknowledgment");
            }
            return response;
          };
          try {
            for (let i = 0; i < scopes.length; i += 16) {
              await Promise.all(
                scopes.slice(i, i + 16).map(async (scope, j) => {
                  const status = await replayPending({
                    endpoint: location.origin,
                    offline: { namespace: scope.joinId },
                    token: async () => tokens[i + j],
                  });
                  if (status.dropped || status.storageErrors)
                    throw Error("Queue loss");
                  pending += status.pending;
                }),
              );
            }
          } finally {
            window.fetch = send;
          }
          return { withheld, pending };
        },
        { scopes, tokens, missed },
      );
    }
    assert.deepEqual(await replay(lostAcks), {
      withheld: lostAcks,
      pending: lostAcks * perPeer,
    });
    await page.reload();
    assert.deepEqual(await replay(0), { withheld: 0, pending: 0 });
    const report = await (
      await fetch(
        endpoint + "/api/report?from=" + start + "&to=" + (start + 62000),
      )
    ).json();
    assert.equal(report.Partial, false);
    assert.equal(report.Rooms.length, peers / 2);
    assert.ok(
      report.Rooms.every(
        (r) =>
          r.Clients === 2 &&
          r.Reconnects === 2 &&
          r.Samples === 2 * windows * tracks &&
          r.Up === windows * tracks * 10000 &&
          r.Down === r.Up &&
          r.First === start &&
          r.Last === start + 61000,
      ),
    );
    const rows = fs
      .readFileSync(records, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(rows.length, saved);
    assert.equal(new Set(rows.map((row) => row.id)).size, saved);
    const metrics = await (await fetch(endpoint + "/metrics")).text();
    const accepted = (peers + lostAcks) * perPeer;
    assert.ok(metrics.includes("observer_rows_total " + accepted + "\n"));
    assert.match(metrics, /^observer_rejected_total 0$/m);
    assert.match(metrics, /^observer_storage_errors_total 0$/m);
    console.log({
      rooms: report.Rooms.length,
      peers,
      saved,
      lostAcks,
      accepted,
      stored: rows.length,
    });
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      if (collector.exitCode === null) collector.kill();
      await closed;
      if (fs.existsSync(records)) fs.unlinkSync(records);
    }
  }
}

test().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
