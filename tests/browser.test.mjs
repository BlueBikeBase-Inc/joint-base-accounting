import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
test("モバイル画面から申請・別会員の投票・購入確定・取引履歴", async (t) => {
  const db = await fixture();
  await db.income();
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
  await page.route("https://account.test/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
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
  await page
    .getByText(/使用可能額/)
    .first()
    .waitFor();
  const purchases = () =>
    page.getByRole("button", { name: "購入申請", exact: true }).click();
  await purchases();
  const request = page.locator("form").filter({ hasText: "新規購入申請" });
  for (const [label, value] of [
    ["商品", "工具"],
    ["数量", "1"],
    ["店舗", "共同商店"],
    ["予定額（円）", "7200"],
    ["目的", "修理"],
  ])
    await request.getByLabel(label, { exact: true }).fill(value);
  await request.getByRole("button", { name: "登録" }).click();
  await page.getByRole("heading", { name: /工具/ }).waitFor();
  await session("bb");
  await page.reload();
  await purchases();
  await page
    .locator("form")
    .filter({ hasText: "投票" })
    .getByRole("button", { name: "登録" })
    .click();
  await page
    .getByText(/承認済み/)
    .first()
    .waitFor();
  await session("aa");
  await page.reload();
  await purchases();
  const complete = page.locator("form").filter({ hasText: "購入確定" });
  await complete.getByLabel("実額（円）").fill("7100");
  await complete.getByLabel("支払勘定ID").fill("cash");
  await complete.getByLabel("購入日時").fill("2026-01-02T10:00");
  await complete.getByRole("button", { name: "登録" }).click();
  await page
    .getByText(/購入済み/)
    .first()
    .waitFor();
  await page.getByRole("button", { name: "取引履歴" }).click();
  await page.getByRole("cell", { name: "PURCHASE", exact: true }).waitFor();
  assert.equal(
    db.scalar("select balance from balances where account='cash'"),
    92900,
  );
  assert.deepEqual(errors, []);
  const gid = crypto.randomUUID();
  db.raw
    .prepare(
      "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,'C-mobile','north','ann',?)",
    )
    .run(gid, Date.now());
  db.raw.prepare("INSERT INTO line_group_policies(binding) VALUES(?)").run(gid);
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
});
