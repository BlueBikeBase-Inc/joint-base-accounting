import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
test("モバイル画面から申請・別会員の投票・購入確定・取引履歴", async (t) => {
  const db = await fixture();
  db.raw.exec(
    "UPDATE workspaces SET name=CASE id WHEN 'north' THEN '北の共同拠点' ELSE '南の共同拠点' END; UPDATE accounts SET name=CASE id WHEN 'cash' THEN '拠点現金' WHEN 'sales' THEN '売上・会費収益' WHEN 'expense' THEN '活動費' ELSE '未払金' END",
  );
  await db.income();
  db.raw.exec(
    "insert into accounts values('north','bank','共同銀行預金','FUND',1)",
  );
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      (existsSync("/usr/lib/chromium/chromium")
        ? "/usr/bin/chromium"
        : undefined),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let failIncome = false;
  const submissions = [];
  await page.route("https://account.test/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/config.json") return route.fulfill({ json: { liffId: "" } });
    if (path.startsWith("/api/")) {
      const headers = await req.allHeaders();
      const response = await handle(
        new Request(req.url(), {
          method: req.method(),
          headers,
          body: req.postDataBuffer() ?? undefined,
        }),
        {},
        db.db,
      );
      if (path === "/api/incomes" && req.method() === "POST") {
        submissions.push({
          body: req.postData(),
          key: headers["idempotency-key"],
        });
        if (failIncome) {
          failIncome = false;
          return route.abort("failed");
        }
      }
      return route.fulfill({
        status: response.status,
        body: await response.text(),
        headers: Object.fromEntries(response.headers),
      });
    }
    const file = path === "/" ? "/index.html" : path;
    await route.fulfill({
      body: await readFile("dist/web" + file),
      contentType: file.endsWith(".js")
        ? "application/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
  });
  await page.clock.setFixedTime(new Date("2026-12-01T00:00:00Z"));
  const session = (value) =>
    context.addCookies([
      {
        name: "__Host-session",
        value,
        url: "https://account.test",
        httpOnly: true,
        secure: true,
        sameSite: "Strict",
      },
    ]);
  await session("aa");
  await page.goto("https://account.test");
  await page.getByText("現在使えるお金").first().waitFor();
  async function shot(name) {
    if (!process.env.CAPTURE_REVIEW) return;
    await mkdir("docs/review-v0.5", { recursive: true });
    await page.screenshot({ path: "docs/review-v0.5/" + name + ".png" });
  }
  for (const [width, height] of [
    [320, 780],
    [390, 844],
    [1280, 850],
  ]) {
    await page.setViewportSize({ width, height });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.equal(
      await page
        .locator(".funds")
        .evaluate((el) => getComputedStyle(el).scrollSnapType),
      "x mandatory",
    );
    assert.equal(await page.locator(".fund.cash").count(), 1);
    assert.equal(await page.locator(".fund.bank").count(), 1);
    await shot("home-" + width);
    if (width === 320) {
      await page.locator(".funds").focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        () => document.querySelector(".funds").scrollLeft > 0,
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "150%";
      });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
        document.querySelector(".funds").scrollLeft = 0;
      });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "お金が入った" }).click();
  await page.getByLabel("何のお金か").selectOption({ label: "会費" });
  await page
    .getByLabel("入金先", { exact: true })
    .selectOption({ label: "拠点現金" });
  await page
    .getByLabel("収益科目", { exact: true })
    .selectOption({ label: "売上・会費収益" });
  await page.getByLabel("金額（円）").fill("1000");
  await page.getByLabel("内容", { exact: true }).fill("12月の会費");
  await page.getByLabel("受領日時（日本時間）").fill("2026-12-01T09:00");
  await shot("income-390");
  await page.getByRole("button", { name: "確認する" }).click();
  await shot("income-confirm-390");
  await page.locator("form").evaluate((f) => {
    f.requestSubmit();
    f.requestSubmit();
  });
  assert.equal(await page.locator("dialog[open]").count(), 1);
  failIncome = true;
  await page.getByRole("button", { name: "確定する" }).click();
  await page.getByRole("button", { name: "再試行" }).click();
  await page.getByText("現在使えるお金").first().waitFor();
  assert.deepEqual(submissions[0], submissions[1]);
  assert.equal(submissions.length, 2);
  const lines = db.raw
    .prepare(
      "select l.account,l.side,l.amount from lines l join entries e on e.w=l.w and e.id=l.e where e.occurred='2026-12-01T00:00:00.000Z' order by n",
    )
    .all();
  assert.deepEqual(
    lines.map((l) => [l.account, l.side, l.amount]),
    [
      ["cash", "DEBIT", 1000],
      ["sales", "CREDIT", 1000],
    ],
  );
  const purchases = () =>
    page.getByRole("button", { name: "申請・承認", exact: true }).click();
  const confirm = async (f) => {
    await f.getByRole("button", { name: "確認する" }).click();
    await page.getByRole("button", { name: "確定する" }).click();
  };
  await purchases();
  await page.getByText("新規購入申請", { exact: true }).click();
  const request = page.locator("form").filter({ hasText: "購入するもの" });
  for (const [label, value] of [
    ["商品", "工具"],
    ["数量", "1"],
    ["店舗", "共同商店"],
    ["予定額（円）", "7200"],
    ["目的", "修理"],
  ])
    await request.getByLabel(label, { exact: true }).fill(value);
  await confirm(request);
  await page.locator("summary").filter({ hasText: "工具" }).waitFor();
  await session("bb");
  await page.reload();
  await purchases();
  await page.locator("summary").filter({ hasText: "工具" }).click();
  await confirm(page.locator("form").filter({ hasText: "投票" }));
  await page
    .locator("summary")
    .filter({ hasText: /工具.*承認済み/ })
    .waitFor();
  await session("aa");
  await page.reload();
  await purchases();
  await page.locator("summary").filter({ hasText: "工具" }).click();
  const complete = page.locator("form").filter({ hasText: "購入確定" });
  await complete.getByLabel("実額（円）").fill("7100");
  await complete
    .getByLabel("支払元")
    .selectOption({ label: "拠点払い · 拠点現金" });
  await complete.getByLabel("購入日時").fill("2026-01-02T10:00");
  await confirm(complete);
  await page
    .getByText(/購入済み/)
    .first()
    .waitFor();
  await page.getByRole("button", { name: "取引履歴" }).click();
  await page.getByRole("heading", { name: /の取引/ }).waitFor();
  const targetMonth = "2026年01月";
  for (
    let i = 0;
    i < 24 && !(await page.getByRole("heading", { name: targetMonth }).count());
    i++
  ) {
    const old = await page
      .locator(".calendar button")
      .first()
      .getAttribute("aria-label");
    await page
      .getByRole("button", {
        name: old.slice(0, 7) > "2026-01" ? "前月" : "翌月",
        exact: true,
      })
      .click();
    await page.waitForFunction(
      (old) =>
        document
          .querySelector(".calendar button")
          .getAttribute("aria-label") !== old,
      old,
    );
  }
  await page
    .getByRole("button", { name: "2026-01-02 1件", exact: true })
    .click();
  await page.getByRole("heading", { name: "工具" }).waitFor();
  await shot("calendar-390");
  assert.equal(
    db.scalar("select balance from balances where account='cash'"),
    93900,
  );
  assert.deepEqual(errors, []);
  await db.run("transfer-rule", "", {
    src: "cash",
    expectedVersion: 0,
    policy: {
      eligible: ["bob"],
      required: 1,
      self: false,
      cancel: ["ann"],
      execute: ["ann"],
      noVote: "RECORD_ONLY",
      evidenceRequired: false,
    },
  });
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  await page.getByRole("button", { name: "資金移動", exact: true }).click();
  const requestTransfer = page
    .locator("form")
    .filter({ hasText: "資金移動を申請" });
  await requestTransfer.getByLabel("移動元").selectOption("cash");
  await requestTransfer.getByLabel("移動先").selectOption("bank");
  await requestTransfer.getByLabel("移動額（円）").fill("3000");
  await requestTransfer.getByLabel("移動予定日").fill("2026-01-03");
  await requestTransfer.getByLabel("目的").fill("現金を預け入れ");
  await shot("transfer-request");
  await confirm(requestTransfer);
  await page.locator("summary").filter({ hasText: "承認待ち" }).waitFor();
  await session("bb");
  await page.reload();
  await page.locator("summary").filter({ hasText: "承認待ち" }).click();
  const voteTransfer = page.locator("form").filter({ hasText: "移動の投票" });
  await voteTransfer.getByLabel("判断").selectOption("YES");
  await voteTransfer.scrollIntoViewIfNeeded();
  await shot("transfer-approve");
  await confirm(voteTransfer);
  await page.locator("summary").filter({ hasText: "承認済み" }).waitFor();
  await session("aa");
  await page.reload();
  await page.locator("summary").filter({ hasText: "承認済み" }).click();
  const executeTransfer = page
    .locator("form")
    .filter({ hasText: "資金移動の実行記録" });
  await executeTransfer.getByLabel("実際の移動額（円）").fill("3000");
  await executeTransfer
    .getByLabel("実行日時（日本時間）")
    .fill("2026-01-03T12:30");
  await executeTransfer.scrollIntoViewIfNeeded();
  await shot("transfer-execute");
  await confirm(executeTransfer);
  await page.locator("summary").filter({ hasText: "記帳済み" }).click();
  await page.getByRole("button", { name: "確定仕訳を見る" }).click();
  await page.getByRole("heading", { name: "現金を預け入れ" }).waitFor();
  await shot("calendar-transfer");
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  const recent = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: "最近の取引" }) });
  await recent.locator(".expense").waitFor();
  assert.match(await recent.locator(".expense").textContent(), /−/);
  assert.match(
    await recent.locator(".transfer").locator("..").textContent(),
    /→/,
  );
  await recent.scrollIntoViewIfNeeded();
  await shot("home-recent");
  const gid = crypto.randomUUID();
  db.raw
    .prepare(
      "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,'C-mobile','north','ann',?)",
    )
    .run(gid, Date.now());
  db.raw.prepare("INSERT INTO line_group_policies(binding) VALUES(?)").run(gid);
  await page.goto("https://account.test/?screen=line-groups");
  await page.getByText("BOT返信のプレビュー", { exact: true }).click();
  await page.locator(".bot-preview h3").first().waitFor();
  await page.locator(".bot-preview").scrollIntoViewIfNeeded();
  await shot("bot-menu-preview");
  await page.getByLabel("確認する返信").selectOption("/残高");
  await page
    .locator(".bot-preview p")
    .filter({ hasText: "公開が設定されていません" })
    .waitFor();
  await shot("bot-private-preview");
  await db.run("group-policy", gid, {
    expectedVersion: 1,
    scopes: ["balance"],
    topics: [],
  });
  await page.reload();
  await page.getByText("BOT返信のプレビュー", { exact: true }).click();
  await page.getByLabel("確認する返信").selectOption("/残高");
  await page
    .locator(".bot-preview p")
    .filter({ hasText: "現在使えるお金" })
    .waitFor();
  await page.locator(".bot-preview").scrollIntoViewIfNeeded();
  await shot("bot-balance-preview");
  await page.goto("https://account.test/?screen=incomes&b=" + gid);
  await page.getByRole("heading", { name: "入金の記録" }).waitFor();
  db.raw
    .prepare("UPDATE line_group_bindings SET ended_at=unixepoch() WHERE id=?")
    .run(gid);
  await page.goto("https://account.test/?screen=incomes&b=" + gid);
  await page.getByRole("status").filter({ hasText: "権限" }).waitFor();
  assert.equal(
    await page.getByRole("heading", { name: "入金の記録" }).count(),
    0,
  );
  await page.goto("https://account.test/?screen=policy");
  await page.getByRole("heading", { name: "承認・支払いルール" }).waitFor();
  assert.equal(await page.getByLabel("必要な賛同票数").inputValue(), "1");
  const old = JSON.parse(
    db.scalar("select policy from workspaces where id='north'"),
  );
  await confirm(page.locator("form").filter({ hasText: "承認・支払いルール" }));
  await page.getByRole("status").filter({ hasText: "登録しました" }).waitFor();
  const saved = JSON.parse(
    db.scalar("select policy from workspaces where id='north'"),
  );
  for (const k of Object.keys(old))
    if (k !== "version") assert.deepEqual(saved[k], old[k]);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [screen, heading] of [
      ["incomes", "入金の記録"],
      ["reports", "月次集計"],
      ["evidence", "証憑・照合"],
      ["transactions", "取引履歴"],
      ["purchases", "購入申請"],
    ]) {
      await page.goto("https://account.test/?screen=" + screen);
      await page
        .getByRole("heading", { name: heading, exact: true })
        .first()
        .waitFor();
      await page.locator("#content > div").waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        screen + " " + width,
      );
    }
  }
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  await page.getByRole("button", { name: "お金が入った" }).click();
  await page.goBack();
  await page.getByText("現在使えるお金").first().waitFor();
  await session("bb");
  await page.goto("https://account.test/?screen=policy");
  await page.getByRole("status").filter({ hasText: "権限" }).waitFor();
  await session("cc");
  await page.goto("https://account.test/?screen=incomes");
  await page.getByRole("heading", { name: "閲覧会員" }).waitFor();
  assert.equal(await page.locator("form").count(), 0);
  db.raw.exec("update members set status='LEFT' where w='south' and id='bob'");
  for (const status of ["LEFT", "SUSPENDED", "PENDING"]) {
    db.raw
      .prepare("update members set status=? where w='north' and id='bob'")
      .run(status);
    await session("bb");
    await page.goto("https://account.test/?screen=incomes");
    await page.getByRole("heading", { name: "拠点参加" }).waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "入金の記録" }).count(),
      0,
    );
  }
  assert.deepEqual(errors, []);
});
