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
    await page.getByText("产品全员会议").last().waitFor();
    await page.locator("canvas").first().waitFor();
    await page.waitForTimeout(450);
    await page.screenshot({ path: ".tmp/desktop.png" });
    await page.getByText("质量", { exact: true }).click();
    await page.getByText("事件时间线", { exact: true }).click();
    await page
      .locator("td")
      .getByText("reconnected", { exact: true })
      .waitFor();
    await page.getByPlaceholder("事件 / SID / joinId").fill("join-demo");
    await page.locator("tbody button").first().click();
    await page.getByText("筛选参与者 PA_0017 ×").waitFor();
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
      const search = page.getByPlaceholder("事件 / SID / joinId");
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
      await page
        .getByPlaceholder("事件 / SID / joinId")
        .fill("ice-path-changed");
      assert.equal(await page.locator("tbody tr").count(), 2);
      await page.getByPlaceholder("事件 / SID / joinId").fill("");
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
      await page.getByPlaceholder("事件 / SID / joinId").fill("udp");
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
      assert.match(await page.locator("body").innerText(), /采集吞吐/);
    }
    assert.deepEqual(problems, []);
    console.log("PASS desktop mobile timeline focus filters export");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
