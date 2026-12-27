const { chromium } = require("../../client-sdk-js/node_modules/playwright");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 980 },
    });
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e)));
    page.setDefaultTimeout(8000);
    const url = process.env.OBSERVER_URL || "http://127.0.0.1:8790";
    await page.goto(url + "/#demo");
    await page.getByRole("heading", { name: "Product all-hands" }).waitFor();
    const language = page.locator("select.language");
    assert.equal(await language.inputValue(), "en");
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    assert.doesNotMatch(
      await page.locator(".alerts").innerText(),
      /\p{Script=Han}/u,
    );
    const file = page.waitForEvent("download");
    await page.getByRole("button", { name: /Export diagnostics/ }).click();
    const exported = JSON.parse(
      await require("node:fs/promises").readFile(
        await (await file).path(),
        "utf8",
      ),
    );
    assert.ok(exported.Alerts.length > 0);
    assert.doesNotMatch(JSON.stringify(exported.Alerts), /\p{Script=Han}/u);
    assert.equal(exported.Rooms[0].Name, "Product all-hands");
    assert.ok(!("PeerNames" in exported));
    await page.getByRole("button", { name: "Event timeline" }).click();
    await page.getByPlaceholder(/Event .*joinId/).fill("join-demo");
    for (const width of [390, 1024, 1440]) {
      await page.setViewportSize({ width, height: 932 });
      await page.waitForTimeout(120);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
    }
    await language.selectOption("zh-CN");
    assert.equal(
      await page.getByPlaceholder(/事件 .*joinId/).inputValue(),
      "join-demo",
    );
    await page.reload();
    await page.getByRole("heading", { name: "产品全员会议" }).waitFor();
    assert.equal(await language.inputValue(), "zh-CN");
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    const demoButtons = page.getByRole("button", {
      name: /查看演示数据|打开 300 人会议演示|返回真实数据/,
    });
    if (!(await (await page.request.get(url + "/healthz")).json()).demo) {
      const empty = url + "/?from=1609459200000&until=1609459260000";
      const emptyHeading = page.getByRole("heading", {
        name: "当前时间窗口没有会议",
      });
      await page.goto(empty);
      await emptyHeading.waitFor();
      assert.equal(await demoButtons.count(), 0);
      await page.goto(url + "/");
      const live = page.locator(".badge:not(.demo)");
      const liveResponse = () =>
        page.waitForResponse((r) => {
          const u = new URL(r.url());
          return (
            u.pathname === "/api/report" &&
            u.searchParams.get("demo") === "0" &&
            u.searchParams.get("room") === "" &&
            r.ok()
          );
        });
      await live.waitFor();
      await page.evaluate(() => {
        location.hash = "demo";
      });
      await page.locator(".badge.demo").waitFor();
      await page.getByText("产品全员会议").last().waitFor();
      assert.equal(await demoButtons.count(), 0);
      await Promise.all([liveResponse(), page.goBack()]);
      await live.waitFor();
      assert.equal(await page.locator(".badge.demo").count(), 0);
      assert.equal(await page.getByText("产品全员会议").count(), 0);
      await page.goForward();
      await page.getByText("产品全员会议").last().waitFor();
      await Promise.all([
        liveResponse(),
        page.evaluate(() => {
          location.hash = "";
        }),
      ]);
      await live.waitFor();
      assert.equal(await demoButtons.count(), 0);
    }
    await page.goto(url + "/#demo");
    await page.getByText("产品全员会议").last().waitFor();
    await page.locator("canvas").first().waitFor();
    assert.equal(await demoButtons.count(), 0);
    await page.waitForTimeout(450);
    await page.screenshot({ path: ".tmp/desktop.png" });
    await page.getByText("质量", { exact: true }).click();
    await page.getByText("事件时间线", { exact: true }).click();
    await page
      .locator("td")
      .getByText("reconnected", { exact: true })
      .waitFor();
    await page.getByPlaceholder(/事件 .*joinId/).fill("join-demo");
    await page.locator("tbody button").first().click();
    await page.getByText(/筛选参与者 .*PA_0017 ×/).waitFor();
    await page.getByText("订阅明细", { exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByText("导出诊断报告", { exact: false }).click();
    assert.match((await download).suggestedFilename(), /RM_DEMO1/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: ".tmp/mobile.png" });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    if (process.env.TEST_GRAFANA) {
      await page.setViewportSize({ width: 1440, height: 980 });
      await page.goto(url + "/?end=2026-12-26T22:06&view=rtcstats");
      const connection = page.getByLabel("WebRTC 连接");
      await connection.waitFor();
      assert.equal(await connection.locator("option").count(), 3);
      assert.match(
        await page.locator(".rtc-summary").innerText(),
        /103 条调用/,
      );
      await connection.selectOption({ index: 1 });
      const selected = await connection.inputValue();
      const search = page.getByPlaceholder(/事件 .*joinId/);
      await search.fill("onconnectionstatechange");
      await page
        .locator("tbody")
        .getByText("connected", { exact: true })
        .waitFor();
      assert.equal(await page.locator("tbody tr").count(), 2);
      await page.getByText("事件时间线", { exact: true }).click();
      await search.fill("rtcstats.close");
      await page
        .locator("tbody button")
        .filter({ hasText: "rtcstats.close" })
        .first()
        .click();
      assert.ok(await connection.inputValue());
      await connection.selectOption(selected);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        390,
      );
      await page.setViewportSize({ width: 1440, height: 980 });
      await page.goto(url + "/?end=2026-12-26T21:34&view=observertc");
      const summary = page.locator(".rtc-summary");
      await summary.waitFor();
      assert.match(await summary.innerText(), /2 个参与者/);
      assert.match(await summary.innerText(), /4\.3 \/ 5/);
      await page.getByPlaceholder(/事件 .*joinId/).fill("ice-path-changed");
      assert.equal(await page.locator("tbody tr").count(), 2);
      await page.getByPlaceholder(/事件 .*joinId/).fill("");
      await page.locator("tbody button").first().click();
      await page
        .locator(".rtc-summary")
        .filter({ hasText: "1 个参与者" })
        .waitFor();
      await page.goto(url + "/?end=2026-12-26T21:16");
      await page
        .locator("h1")
        .filter({ hasText: "observer-browser" })
        .waitFor();
      await page.getByLabel("统计来源").selectOption("client");
      await page
        .getByText(/客户端样本/)
        .first()
        .waitFor();
      await page.getByText("事件时间线", { exact: true }).click();
      await page.getByPlaceholder(/事件 .*joinId/).fill("udp");
      await page
        .locator("tbody")
        .getByText("ice", { exact: true })
        .first()
        .waitFor();
      await page.goto(url + "/?end=2026-12-26T20:57");
      await page.locator("h1").filter({ hasText: "obs-test" }).waitFor();
      await page.goto(url + "/grafana/d/lk-observer/livekit-observer");
      await page.waitForTimeout(3800);
      console.log((await page.locator("body").innerText()).slice(0, 380));
      assert.match(
        await page.locator("body").innerText(),
        /Ingestion throughput/,
      );
    }
    assert.deepEqual(problems, []);
    console.log(
      "PASS English and Chinese, demo route, desktop, mobile, timeline, filters, export",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
