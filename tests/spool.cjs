// A loopback relay withholds one committed ACK. Restart the test SFU, then
// verify every durable ID, including the ambiguous first batch, exactly once.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

async function run() {
  fs.mkdirSync(path.resolve(".tmp"), { recursive: true });
  const folder = fs.mkdtempSync(path.resolve(".tmp/spool-"));
  const journal = path.join(folder, "events.jsonl");
  const spool = path.join(folder, "pending");
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(OBSERVER_|LIVEKIT_|CLICKHOUSE_|LK_MESH_CONFIG)/.test(k))
      delete env[k];
  const secret = randomBytes(32).toString("hex"),
    ingest = randomBytes(32).toString("hex");
  const children = [];
  const launch = (bin, args, extra) => {
    const child = spawn(bin, args, {
      env: { ...env, ...extra },
      windowsHide: true,
      stdio: "ignore",
    });
    children.push(child);
    return child;
  };
  async function stop(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, "exit");
    child.kill("SIGKILL");
    await exit;
  }
  async function until(check) {
    for (let n = 0; n < 120; n++) {
      if (await check()) return;
      await delay(150);
    }
    throw Error("timed out");
  }
  const endpoint = "http://127.0.0.1:18796";
  let acknowledge = false,
    commits = 0,
    attempts = 0,
    ackRequests = 0;
  const proxy = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    attempts++;
    if (req.headers["x-observer-ack"] === "collector-v1") ackRequests++;
    if (!acknowledge && commits > 0) {
      res.writeHead(503).end();
      return;
    }
    try {
      const response = await fetch(endpoint + "/api/ingest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: req.headers.authorization,
        },
        body: Buffer.concat(parts),
        signal: AbortSignal.timeout(3000),
      });
      if (response.status === 204) commits++;
      res.writeHead(acknowledge ? response.status : 503).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  try {
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const observer = launch(
      process.env.TEST_OBSERVER || "bin/observer.exe",
      ["-addr", "127.0.0.1:18796"],
      { OBSERVER_FILE: journal, OBSERVER_INGEST_KEY: ingest },
    );
    await until(() =>
      fetch(endpoint + "/healthz")
        .then((r) => r.ok)
        .catch(() => false),
    );
    assert.equal(observer.exitCode, null);
    const start = () =>
      launch(process.env.TEST_SFU || "bin/livekit-observed.exe", [], {
        OBSERVER_URL: "http://127.0.0.1:" + proxy.address().port,
        OBSERVER_SPOOL_DIR: spool,
        OBSERVER_INGEST_KEY: ingest,
        LIVEKIT_CONFIG:
          'port: 17970\nbind_addresses: ["127.0.0.1"]\nrtc:\n  node_ip: 127.0.0.1\n  use_external_ip: false\n  enable_loopback_candidate: true\n  udp_port: 17972\n  tcp_port: 17971\nkeys:\n  queue-probe: ' +
          secret +
          "\n",
      });
    const first = start();
    await until(() =>
      fetch("http://127.0.0.1:17970/")
        .then((r) => r.ok)
        .catch(() => false),
    );
    assert.equal(first.exitCode, null);
    const client = launch(
      process.env.LIVEKIT_CLI || "../others/lk_2.18.2_windows_amd64/lk.exe",
      [
        "perf",
        "load-test",
        "--room",
        "spool-proof",
        "--video-publishers",
        "1",
        "--subscribers",
        "1",
        "--duration",
        "9s",
      ],
      {
        LIVEKIT_URL: "ws://127.0.0.1:17970",
        LIVEKIT_API_KEY: "queue-probe",
        LIVEKIT_API_SECRET: secret,
      },
    );
    assert.equal((await once(client, "exit"))[0], 0);
    const files = () =>
      fs.readdirSync(spool).filter((f) => f.endsWith(".json"));
    await until(() => commits === 1 && attempts >= 2 && files().length >= 2);
    await delay(600);
    await stop(first);
    const batches = files();
    const ids = batches.flatMap((f) => {
      const data = fs.readFileSync(path.join(spool, f), "utf8");
      assert.ok(!data.includes(secret) && !data.includes(ingest));
      return JSON.parse(data).map((e) => e.id);
    });
    assert.ok(ids.length > 1 && new Set(ids).size === ids.length);
    acknowledge = true;
    const second = start();
    await until(() => files().length === 0);
    assert.equal(second.exitCode, null);
    const rows = fs
      .readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const saved = new Set(rows.map((row) => row.id));
    assert.equal(saved.size, rows.length);
    assert.equal(saved.size, ids.length);
    assert.equal(ackRequests, attempts);
    assert.ok(
      ids.every((id) => saved.has(id)) &&
        rows.some((r) => r.origin === "sfu" && r.kind === "sample"),
    );
    console.log("Restart and lost ACK OK", {
      batches: batches.length,
      ids: ids.length,
      unique: saved.size,
      attempts,
      commits,
    });
  } finally {
    for (const c of children.reverse()) await stop(c);
    proxy.closeAllConnections();
    proxy.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
