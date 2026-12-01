import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { handle } from "../apps/api/src/index.ts";
import { setup } from "./v07-support.mjs";
test("A09 ブラウザで招待・即時作成・参加・承認・会計切替・内部振替・終了", async (t) => {
  const f = await setup(t),
    browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
      args: ["--no-sandbox"],
    });
  t.after(() => browser.close());
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6500);
  const session = (value) =>
    ctx.addCookies([{ name: "__Host-session", value, url: f.base }]);
  let errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const entriesSent = [];
  await page.route(f.base + "/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/config.json") return route.fulfill({ json: { liffId: "" } });
    if (path === "/api/me")
      entriesSent.push(await req.headerValue("x-group-entry"));
    if (path.startsWith("/api/")) {
      const r = await handle(
        new Request(req.url(), {
          method: req.method(),
          body: req.postDataBuffer() ?? undefined,
          headers: await req.allHeaders(),
        }),
        f.env,
        f.db,
      );
      return route.fulfill({
        status: r.status,
        body: await r.text(),
        headers: Object.fromEntries(r.headers),
      });
    }
    return route.fulfill({
      body: readFileSync("dist/web" + (path === "/" ? "/index.html" : path)),
      contentType: path.endsWith(".js")
        ? "application/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
  });
  async function shot(name) {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      name,
    );
    if (process.env.CAPTURE_V07) {
      mkdirSync("docs/review-v0.7", { recursive: true });
      await page.screenshot({
        path: "docs/review-v0.7/" + name + ".png",
        fullPage: true,
      });
    }
  }
  const entry = f.base + "/?entry=" + f.entry;
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const card = (name) =>
    page
      .locator("article")
      .filter({ has: page.getByText(name, { exact: true }) });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const submit = async (form) => {
    await form.getByRole("button", { name: "確認する", exact: true }).click();
    await click("確定する");
    await page.getByText("登録しました。", { exact: true }).waitFor();
  };
  const manage = async () => {
    await click("その他");
    await click("精算・終了");
    await heading("精算・終了").waitFor();
  };
  await session("aa");
  // Model the two navigations performed by the external SDK. Neither primary
  // navigation nor a secondary URL missing the entry may reuse a cached group.
  await page.goto(f.base);
  await heading("グループから会計を開く").waitFor();
  await page.evaluate(() => sessionStorage.setItem("group-entry", "stale"));
  await page.goto(f.base + "/?liff.state=opaque");
  await heading("グループから会計を開く").waitFor();
  await page.goto(f.base);
  await heading("グループから会計を開く").waitFor();
  assert.deepEqual(entriesSent, []);
  await page.goto(entry);
  await page.getByText("このグループにはまだ会計がありません。").waitFor();
  assert.deepEqual(entriesSent, [f.entry]);
  await shot("group-empty");
  await click("新しい会計を作る");
  await page.getByLabel("会計名", { exact: true }).fill("イベント会計");
  await page.getByLabel("種類").selectOption("PERIOD");
  await page.getByLabel("開始日").fill("2020-01-01");
  await page.getByLabel("終了日").fill("2099-12-31");
  await page.getByLabel("グループの会計一覧に名称を公開").check();
  await shot("period-create");
  await click("会計を作成する");
  await page.getByText("現在使えるお金").first().waitFor();
  const w = f.scalar("select id from workspaces where name='イベント会計'");
  await f.seed(w, 45);
  const d = await f.create("運営会計", "bb");
  await session("bb");
  await page.goto(entry);
  await card("イベント会計")
    .getByRole("button", { name: "参加を申請" })
    .click();
  await page.getByText("オーナーの承認をお待ちください。").waitFor();
  await shot("pending");
  await session("aa");
  await page.goto(entry);
  await card("イベント会計").getByRole("button").click();
  await click("その他");
  await click("会員管理");
  const approval = page.locator("form").filter({ has: heading("参加を承認") });
  await approval.getByLabel("許可する操作").selectOption(["overview"]);
  await shot("permissions");
  await submit(approval);
  await manage();
  await page.getByText("別の会計へ資金を移す", { exact: true }).click();
  const proposal = page
    .locator("form")
    .filter({ has: heading("内部振替を申し込む") });
  await proposal.getByLabel("受取会計").selectOption({ label: "運営会計" });
  await proposal.getByLabel("支払元").selectOption(f.fund(w));
  await proposal.getByLabel("開始資金の返還額（円）").fill("10");
  await proposal.getByLabel("その他の移動額（円）").fill("35");
  await proposal.getByLabel("摘要").fill("イベント精算");
  await proposal.getByLabel("双方が所属する会計主体名").fill("共同活動組合");
  await proposal.getByLabel("会計主体の確認").selectOption("yes");
  await shot("settlement-request");
  await submit(proposal);
  await session("bb");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(entry);
  await card("運営会計").getByRole("button").click();
  await manage();
  const accept = page
    .locator("form")
    .filter({ has: heading("内部振替を受け入れる") });
  await accept.getByLabel("会計主体の確認").selectOption("yes");
  await submit(accept);
  await click("その他");
  await click("月次集計");
  await page.getByText("イベント精算による入金").waitFor();
  await shot("incoming");
  await session("aa");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(entry);
  await card("イベント会計").getByRole("button").click();
  await manage();
  await submit(page.locator("form").filter({ has: heading("精算を始める") }));
  await submit(page.locator("form").filter({ has: heading("会計を終了する") }));
  await page
    .getByText("終了した会計です。帳簿と証憑は閲覧できます。")
    .waitFor();
  await shot("closed");
  assert.equal(
    f.scalar("select state from account_lifecycle where w=?", w),
    "CLOSED",
  );
  assert.deepEqual(errors, []);
});
