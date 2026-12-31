const assert = require("node:assert/strict");
const english = require("../deploy/dashboards/observer.json");
const chinese = require("../deploy/dashboards/observer.zh-CN.json");

const mesh = require("../deploy/dashboards/mesh.json");
const meshChinese = require("../deploy/dashboards/mesh.zh-CN.json");
const targets = require("../deploy/mesh-cluster.targets.json");
const reserve = require("../deploy/mesh-reserve.targets.json");

function layout(dashboard, other, expected = 8) {
  const [link] = dashboard.links;
  assert.ok(link.url.includes("/" + other.uid + "/"));
  assert.equal(link.keepTime, true);
  assert.equal(link.targetBlank, false);
  assert.equal(dashboard.panels.length, expected);
  return dashboard.panels.map(({ title, description, targets, ...panel }) => {
    assert.ok(title);
    return {
      ...panel,
      targets: targets.map(({ legendFormat, ...target }) => target),
    };
  });
}

assert.deepEqual(layout(english, chinese), layout(chinese, english));
assert.deepEqual(english.time, chinese.time);
assert.equal(english.refresh, chinese.refresh);
assert.equal(english.uid, "lk-observer");
assert.doesNotMatch(JSON.stringify(english.panels), /\p{Script=Han}/u);
for (const p of chinese.panels) assert.match(p.title, /\p{Script=Han}/u);
assert.deepEqual(layout(mesh, meshChinese, 24), layout(meshChinese, mesh, 24));
assert.match(
  mesh.panels[12].targets[0].expr,
  /lk_mesh_lease_renewals_total.*result!="ok"/,
);
assert.match(mesh.panels[8].targets[2].expr, /lk_mesh_edge_joins_measured_total/);
assert.match(mesh.panels[16].targets[0].expr, /lk_mesh_edge_reserved/);
assert.match(mesh.panels[16].targets[1].expr, /lk_mesh_edge_capacity_queue/);
assert.deepEqual(
  mesh.panels[17].targets.map((t) => t.expr.match(/lk_mesh_edge_(\w+)_total/)[1]),
  ["capacity_waits", "capacity_admitted", "capacity_timeouts", "overlap_refused"],
);
assert.match(mesh.panels[13].targets[0].expr, /lk_mesh_room_fences_total/);
assert.match(mesh.panels[9].targets[2].expr, /lk_mesh_edge_drain_refused_total/);
assert.match(mesh.panels[9].targets[3].expr, /lk_mesh_edge_upgrades_delayed_total/);
assert.match(mesh.panels[9].targets[4].expr, /lk_mesh_edge_upgrades_rejected_total/);
assert.match(mesh.panels[9].targets[5].expr, /lk_mesh_edge_directory_unready_total/);
assert.deepEqual(
  mesh.panels.slice(14, 16).flatMap((p) => p.targets.map((t) => t.expr)),
  [
    'lk_mesh_edge_active_upgrades{mesh_role="edge"}',
    'lk_mesh_edge_signal_requests{mesh_role="edge"}',
    'lk_mesh_edge_upgrade_queue{mesh_role="edge"}',
    'lk_mesh_edge_draining{mesh_role="edge"}',
    'max by (mesh_plane, region, node) (lk_mesh_edge_target_draining{mesh_role="edge"})',
  ],
);
assert.equal(mesh.panels[15].fieldConfig.defaults.max, 1);
assert.deepEqual(
  mesh.panels[20].targets.map((t) => t.expr.match(/lk_mesh_edge_(\w+)_total/)[1]),
  [
    "owner_unavailable", "owner_validation_unavailable", "no_placement",
    "backend_wait_expired", "backend_wait_refused", "backend_wait_canceled",
  ],
);
assert.deepEqual(mesh.panels.slice(18, 20).map((p) => p.targets[0].expr), [
  'sum by (mesh_plane, mesh_region, region) (lk_mesh_edge_target_open_websockets{mesh_role="edge"})',
  'sum by (mesh_plane, mesh_region, region) (increase(lk_mesh_edge_target_accepted_websockets_total{mesh_role="edge"}[1m]))',
]);
for (const p of mesh.panels.slice(18, 20))
  assert.equal(p.targets[0].legendFormat, "{{mesh_plane}} · {{mesh_region}} → {{region}}");
for (const [n, name, group, keys] of [
  [21, "merged", "source", ["0", "1", "mixed"]],
  [22, "coverage", "coverage", ["both", "only0", "only1", "mixed", "unknown"]],
]) {
  const p = mesh.panels[n];
  assert.equal(p.fieldConfig.defaults.unit, "pps");
  assert.deepEqual(p.targets.map((x) => x.expr), keys.map((key) =>
    'sum by (mesh_plane) (rate(lk_mesh_rtp_' + name +
    '_total{mesh_role="sfu",' + group + '="' + key + '"}[1m]))',
  ));
}
assert.equal(
  mesh.panels[23].targets[0].expr,
  'topk(8, sum by (instance, peer, coverage) (rate(lk_mesh_rtp_coverage_total{mesh_role="sfu",coverage=~"only0|only1|mixed"}[1m])))',
);
assert.equal(reserve.filter((t) => t.labels.mesh_role === "sfu").length, 2);
assert.equal(reserve.filter((t) => t.labels.mesh_role === "edge").length, 1);
for (const t of reserve) {
  assert.equal(t.labels.mesh_plane, "reserve");
  assert.equal(t.labels.mesh_region, "reserve");
  assert.match(t.targets[0], /^127\.0\.0\.1:216\d\d$/);
}
for (const name of ["instance", "address"]) {
  const values = [...targets, ...reserve].map((t) =>
    name === "instance" ? t.labels.instance : t.targets[0],
  );
  assert.equal(new Set(values).size, 15);
}
assert.deepEqual(mesh.time, meshChinese.time);
assert.doesNotMatch(JSON.stringify(mesh.panels), /\p{Script=Han}/u);
for (const p of meshChinese.panels) assert.match(p.title, /\p{Script=Han}/u);
for (const [source, dest] of [
  [mesh, english],
  [meshChinese, chinese],
  [english, mesh],
  [chinese, meshChinese],
]) {
  assert.ok(source.links[1].url.includes("/" + dest.uid + "/"));
  assert.ok(source.links[1].keepTime);
}
assert.equal(new Set(targets.map((t) => t.labels.instance)).size, 12);
assert.equal(new Set(targets.flatMap((t) => t.targets)).size, 12);
for (const plane of ["blue", "green"])
  for (const region of ["east", "west"]) {
    const members = targets.filter(
      (t) => t.labels.mesh_plane === plane && t.labels.mesh_region === region,
    );
    assert.equal(members.filter((t) => t.labels.mesh_role === "sfu").length, 2);
    assert.equal(
      members.filter(
        (t) => t.labels.mesh_role === "edge" && t.labels.job === "mesh-edge",
      ).length,
      1,
    );
    for (const t of members)
      assert.match(t.targets[0], /^127\.0\.0\.1:21[45]\d\d$/);
  }
console.log("PASS matching Grafana panels, queries and time ranges");

async function browser(base) {
  const { chromium } = require("../../client-sdk-js/node_modules/playwright");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1550, height: 1620 },
  });
  try {
    const from = Date.now() - 3600000,
      to = Date.now();
    await page.goto(
      base +
        "/grafana/d/lk-observer/livekit-observer?from=" +
        from +
        "&to=" +
        to,
    );
    const sequence = process.env.MESH_DASHBOARDS
      ? [english, chinese, meshChinese, mesh, english]
      : [english, chinese, english];
    for (const [i, dashboard] of sequence.entries()) {
      await page.waitForURL((url) =>
        url.pathname.includes("/d/" + dashboard.uid + "/"),
      );
      for (const panel of dashboard.panels) {
        const h = page.getByText(panel.title, { exact: true }).first();
        await h.waitFor({ timeout: 15000 });
        await h.scrollIntoViewIfNeeded();
      }
      await page.waitForFunction(
        () =>
          !/No data|Query error|Data source not found/i.test(
            document.body.innerText,
          ),
        null,
        { timeout: 10000 },
      );
      const u = new URL(page.url());
      const ms = (key) => {
        const value = u.searchParams.get(key);
        return /^\d+$/.test(value) ? Number(value) : Date.parse(value);
      };
      assert.equal(ms("from"), from);
      assert.equal(ms("to"), to);
      console.log(
        "PASS",
        dashboard.uid,
        dashboard.panels.length + " visible panels and fixed time range",
      );
      if (i === sequence.length - 1) break;
      const next = dashboard.links.find((l) =>
        l.url.includes("/" + sequence[i + 1].uid + "/"),
      );
      assert.ok(next);
      await page.getByText(next.title, { exact: true }).first().click();
    }
  } finally {
    await browser.close();
  }
}
if (process.env.OBSERVER_URL)
  browser(process.env.OBSERVER_URL).catch((e) => {
    console.error(e.name, String(e.message).split("\n")[0]);
    process.exitCode = 1;
  });
