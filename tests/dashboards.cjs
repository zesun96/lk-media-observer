const assert = require("node:assert/strict");
const english = require("../deploy/dashboards/observer.json");
const chinese = require("../deploy/dashboards/observer.zh-CN.json");

function layout(dashboard, other) {
  const [link] = dashboard.links;
  assert.ok(link.url.includes("/" + other.uid + "/"));
  assert.equal(link.keepTime, true);
  assert.equal(link.targetBlank, false);
  assert.equal(dashboard.panels.length, 8);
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
    for (const [i, dashboard] of [english, chinese, english].entries()) {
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
        "8 visible panels and fixed time range",
      );
      if (i === 2) break;
      await page
        .getByText(dashboard.links[0].title, { exact: true })
        .first()
        .click();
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
