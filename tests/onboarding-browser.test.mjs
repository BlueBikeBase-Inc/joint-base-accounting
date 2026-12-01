import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHmac } from "node:crypto";
import { chromium } from "playwright-core";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
import { groupNotifications } from "../packages/notification/src/index.ts";
test("T03/T04/T08 Chromiumで拠点発行・切替・連携・通知・開閉・遅延応答を検証", async (t) => {
  const f = await fixture(),
    url = "https://account.test",
    group = "C" + "example".repeat(18),
    groupName = "共同作業場の運営グループ";
  f.raw.exec(
    "insert into platform_admins values('ann');update workspaces set name=case id when 'north' then '北の作業場' else '南の作業場' end;insert into workspace_settings values('north','TRIAL',1,1,null),('south','LIVE',1,1,null)",
  );
  const env = {
    LINE_CHANNEL_ID: "line",
    LINE_SAME_PROVIDER_LOGIN_CHANNEL: "line",
    LINE_CHANNEL_SECRET: "test-secret",
    LINE_BOT_DESTINATION: "test-bot",
    LINE_ACCESS_TOKEN: "test",
    LINE_LIFF_URL: "https://miniapp.line.me/test",
  };
  const replies = [],
    pushes = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (u, opts) => {
    if (String(u).endsWith("/summary"))
      return Response.json({ groupId: group, groupName });
    if (String(u).endsWith("/reply")) {
      replies.push(JSON.parse(opts.body).messages[0]);
      return new Response();
    }
    throw Error("unexpected external call");
  };
  async function webhook(text, event = crypto.randomUUID()) {
    const body = JSON.stringify({
      destination: "test-bot",
      events: [
        {
          webhookEventId: event,
          type: "message",
          timestamp: Date.now(),
          source: { type: "group", groupId: group, userId: "ann" },
          message: { type: "text", text },
          replyToken: "test",
        },
      ],
    });
    const r = await handle(
      new Request(url + "/api/webhooks/line", {
        method: "POST",
        headers: {
          "x-line-signature": createHmac("sha256", "test-secret")
            .update(body)
            .digest("base64"),
        },
        body,
      }),
      env,
      f.db,
    );
    assert.equal(r.status, 200);
  }
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      (existsSync("/usr/lib/chromium/chromium")
        ? "/usr/bin/chromium"
        : undefined),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  await ctx.addCookies([{ name: "__Host-session", value: "aa", url }]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  let delay = null;
  await page.route(url + "/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/config.json") return route.fulfill({ json: { liffId: "" } });
    if (path.startsWith("/api/")) {
      const headers = await req.allHeaders(),
        r = await handle(
          new Request(req.url(), {
            method: req.method(),
            headers,
            body: req.postDataBuffer() ?? undefined,
          }),
          env,
          f.db,
        );
      if (
        delay &&
        path === "/api/dashboard" &&
        headers["x-workspace-id"] === "north"
      ) {
        const d = delay;
        delay = null;
        d.started();
        await d.wait;
      }
      return route.fulfill({
        status: r.status,
        body: await r.text(),
        headers: Object.fromEntries(r.headers),
      });
    }
    return route.fulfill({
      body: await readFile("dist/web" + (path === "/" ? "/index.html" : path)),
      contentType: path.endsWith(".js")
        ? "text/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
  });
  const shot = async (name, mask = []) => {
    if (process.env.CAPTURE_REVIEW) {
      await mkdir("docs/review-v0.5", { recursive: true });
      await page.screenshot({
        path: "docs/review-v0.5/" + name + ".png",
        mask,
      });
    }
  };
  await page.goto(url);
  await page.getByRole("button", { name: "サービス運営" }).click();
  await page.getByLabel("団体名").fill("レビュー用の新しい作業場");
  await page.getByLabel("運用区分").selectOption("TRIAL");
  await shot("workspace-create");
  await page
    .locator("form")
    .filter({ hasText: "新しい拠点を作成" })
    .getByText("確認する")
    .click();
  await page.getByText("確定する", { exact: true }).click();
  await page
    .getByRole("heading", { name: "レビュー用の新しい作業場", exact: true })
    .waitFor();
  await page.setViewportSize({ width: 1280, height: 850 });
  await shot("platform-list");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("利用する拠点").selectOption("south");
  await page
    .locator("#workspace-context")
    .filter({ hasText: "南の作業場 · 実運用" })
    .waitFor();
  await page.getByText("現在使えるお金").first().waitFor();
  await shot("workspace-switch");
  await page.getByLabel("利用する拠点").selectOption("north");
  await page.getByRole("button", { name: "お金が入った" }).click();
  await page.getByLabel("内容", { exact: true }).fill("未保存");
  page.once("dialog", (d) => d.dismiss());
  await page.getByLabel("利用する拠点").selectOption("south");
  assert.equal(await page.getByLabel("利用する拠点").inputValue(), "north");
  page.once("dialog", (d) => d.accept());
  await page.getByLabel("利用する拠点").selectOption("south");
  await page.getByText("現在使えるお金").first().waitFor();
  let start, release;
  const started = new Promise((r) => (start = r)),
    wait = new Promise((r) => (release = r));
  delay = { started: start, wait };
  await page.getByLabel("利用する拠点").selectOption("north");
  await started;
  await page.getByLabel("利用する拠点").selectOption("south");
  await page.getByText("現在使えるお金").first().waitFor();
  release();
  assert.match(await page.locator("#workspace-context").textContent(), /南/);
  await page.getByLabel("利用する拠点").selectOption("north");
  await page.getByText("現在使えるお金").first().waitFor();
  await page.goto(url + "/?screen=line-groups");
  await page.getByRole("button", { name: "LINE連携コードを発行" }).click();
  const secret = page.locator("code").filter({ hasText: "会計連携" });
  await secret.waitFor();
  await shot("link-issued", [secret]);
  await webhook("こんにちは");
  assert.equal(replies.length, 0);
  await webhook("/help", "unbound");
  await webhook("/help", "unbound");
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /まだ会計拠点と連携されていません/);
  await webhook(await secret.textContent());
  assert.match(replies.at(-1).text, /受付/);
  await page.getByText("受付状態を更新").click();
  await page.getByText("グループ名を確認", { exact: true }).click();
  await page.getByText("このグループとの連携を確定").click();
  await page.locator("dialog").waitFor();
  await shot("link-confirm");
  await page.getByText("確定する", { exact: true }).click();
  await page.getByRole("heading", { name: groupName }).waitFor();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.getByText("グループID", { exact: true }).click();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await shot("group-management");
  await page.setViewportSize({ width: 390, height: 844 });
  const binding = f.scalar("select id from line_group_bindings");
  await f.run("group-policy", binding, {
    expectedVersion: 1,
    scopes: [],
    topics: ["purchase.submitted"],
  });
  await f.submit();
  const event = f.scalar("select event from line_group_deliveries");
  await groupNotifications(
    f.db,
    event,
    "test",
    env.LINE_LIFF_URL,
    async (_, init) => {
      pushes.push(JSON.parse(init.body).messages[0]);
      return new Response();
    },
  );
  await page.goto(url + "/?screen=policy");
  const detail = page.getByText("購入申請ルール", { exact: true });
  await page.getByLabel("必要な賛同票数", { exact: true }).fill("2");
  await detail.click();
  await shot("rule-closed");
  await detail.click();
  assert.equal(
    await page.getByLabel("必要な賛同票数", { exact: true }).inputValue(),
    "2",
  );
  await shot("rule-open");
  await page.setContent(
    '<html lang="ja"><meta charset="utf-8"><style>body{background:#edf3f7;color:#173752;font:16px sans-serif;padding:16px}article{background:white;padding:18px;border-radius:14px;margin-bottom:16px}small{color:#51697c}p{line-height:1.7}</style><small>LINE返信・通知のローカルプレビュー</small><main></main></html>',
  );
  await page.evaluate(
    ([hello, notice]) => {
      for (const [title, lines] of [
        ["未連携のグループ", [hello.text]],
        [
          "新規申請の通知",
          notice.contents.body.contents.map((x) => x.text ?? x.action.label),
        ],
      ]) {
        const card = document.createElement("article");
        const h = document.createElement("strong");
        h.textContent = title;
        card.append(h);
        for (const line of lines) {
          const p = document.createElement("p");
          p.textContent = line;
          card.append(p);
        }
        document.querySelector("main").append(card);
      }
    },
    [replies[0], pushes[0]],
  );
  await shot("bot-onboarding-notice-preview");
});
