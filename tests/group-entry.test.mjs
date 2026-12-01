import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
import { groupNotifications } from "../packages/notification/src/index.ts";
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
async function setup(t) {
  const f = await fixture(),
    base = "https://account.test",
    env = {
      LINE_CHANNEL_ID: "line",
      LINE_SAME_PROVIDER_LOGIN_CHANNEL: "line",
      LINE_CHANNEL_SECRET: "local-test",
      LINE_BOT_DESTINATION: "local",
      LINE_ACCESS_TOKEN: "local",
      LINE_LIFF_URL: "https://miniapp.line.me/local",
    };
  const replies = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    f.raw.close();
  });
  globalThis.fetch = async (url, args) => {
    if (String(url).endsWith("/summary"))
      return Response.json({
        groupId: new URL(url).pathname.split("/")[4],
        groupName: "共同活動グループ",
      });
    if (String(url).endsWith("/reply")) {
      replies.push(JSON.parse(args.body).messages[0]);
      return new Response();
    }
    throw Error("unexpected request");
  };
  const api = async (path, body, token = "aa", w = "north") => {
    const r = await handle(
      new Request(base + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          cookie: "__Host-session=" + token,
          origin: base,
          "x-workspace-id": w,
          "idempotency-key": crypto.randomUUID(),
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      f.db,
    );
    return { status: r.status, ...(await r.json()) };
  };
  async function webhook(
    type,
    options = {},
    g = "G",
    user = "ann",
    id = crypto.randomUUID(),
  ) {
    const body = JSON.stringify({
      destination: "local",
      events: [
        {
          type,
          webhookEventId: id,
          timestamp: Date.now(),
          replyToken: "test",
          source: { type: "group", groupId: g, userId: user },
          ...options,
        },
      ],
    });
    const r = await handle(
      new Request(base + "/api/webhooks/line", {
        method: "POST",
        body,
        headers: {
          "x-line-signature": createHmac("sha256", "local-test")
            .update(body)
            .digest("base64"),
        },
      }),
      env,
      f.db,
    );
    assert.equal(r.status, 200);
  }
  await webhook("join");
  const entry = new URL(
    replies[0].quickReply.items[0].action.uri,
  ).searchParams.get("entry");
  const prove = async (code, user = "ann", g = "G") =>
    webhook(
      "message",
      { message: { type: "text", text: "会計確認 " + code } },
      g,
      user,
    );
  const proof = async (kind, token = "aa", binding, request) => {
    const c = await api(
      "onboard/challenge",
      { entry, kind, binding, request },
      token,
    );
    assert.equal(c.status, 200);
    await prove(c.code, token === "aa" ? "ann" : "bob");
    return c.id;
  };
  const request = async (name, publish = false) => {
    const id = await proof("CREATE");
    const result = await api("onboard/request", {
      proof: id,
      name,
      purpose: "共同活動",
      mode: "TRIAL",
      publish,
    });
    assert.equal(result.status, 200);
    return result.id;
  };
  const approve = async (id) => {
    assert.equal((await api("onboard/approve", { id })).status, 200);
  };
  const create = async (name, publish) => {
    const id = await request(name, publish);
    await approve(id);
    const result = await api("onboard/create", {
      id,
      proof: await proof("CREATE", "aa", null, id),
    });
    assert.equal(result.status, 200, JSON.stringify(result));
    return result.workspace;
  };
  f.raw.exec(
    "INSERT INTO platform_admins VALUES('ann'); UPDATE onboarding_limits SET workspaces=20,per_group=5,members=20,groups=10",
  );
  return {
    ...f,
    base,
    env,
    api,
    webhook,
    replies,
    entry,
    proof,
    prove,
    request,
    approve,
    create,
  };
}
test("v06 T01,T04 招待再送・本人/グループ/用途/期限・退出世代", async (t) => {
  const f = await setup(t);
  await f.webhook("join");
  assert.equal(f.replies.length, 1);
  const c = await f.api("onboard/challenge", {
    entry: f.entry,
    kind: "CREATE",
  });
  await f.prove(c.code, "bob");
  await f.prove(c.code, "ann", "B");
  assert.equal(
    f.scalar(
      "SELECT count(*) FROM group_challenges WHERE verified IS NOT NULL",
    ),
    0,
  );
  await f.prove(c.code);
  await f.prove(c.code);
  assert.equal(f.replies.length, 2);
  assert.equal((await f.api("onboard/join", { proof: c.id })).status, 403);
  f.raw.exec("UPDATE group_challenges SET expires=unixepoch()");
  assert.equal((await f.api("onboard/request", { proof: c.id })).status, 403);
  await f.webhook("leave");
  assert.equal((await f.api("onboard/entry/" + f.entry)).status, 403);
  await new Promise((r) => setTimeout(r, 5));
  await f.webhook("join");
  assert.notEqual(
    new URL(f.replies.at(-1).quickReply.items[0].action.uri).searchParams.get(
      "entry",
    ),
    f.entry,
  );
});
test("v06 T02,T08 許可・利用枠・原子性・同時確定とOutbox", async (t) => {
  const f = await setup(t),
    id = await f.request("共同会計");
  assert.equal(
    (
      await f.api("onboard/challenge", {
        entry: f.entry,
        kind: "CREATE",
        request: id,
      })
    ).status,
    403,
  );
  assert.equal((await f.api("onboard/approve", { id }, "bb")).status, 403);
  await f.approve(id);
  const b = { id, proof: await f.proof("CREATE", "aa", null, id) };
  f.raw.exec("UPDATE onboarding_limits SET per_group=0");
  assert.equal((await f.api("onboard/create", b)).status, 429);
  f.raw.exec(
    "UPDATE onboarding_limits SET per_group=5; CREATE TRIGGER fault BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'fail'); END;",
  );
  assert.equal((await f.api("onboard/create", b)).status, 500);
  assert.equal(f.scalar("SELECT count(*) FROM workspaces"), 2);
  f.raw.exec("DROP TRIGGER fault");
  const results = await Promise.all([
    f.api("onboard/create", b),
    f.api("onboard/create", b),
  ]);
  assert.equal(results.filter((x) => x.status === 200).length, 1);
  const w = results.find((x) => x.workspace).workspace;
  assert.equal(f.scalar("SELECT count(*) FROM accounts WHERE w=?", w), 6);
  assert.equal(f.scalar("SELECT count(*) FROM entries WHERE w=?", w), 0);
  await assert.rejects(
    groupNotifications(
      f.db,
      w,
      "t",
      f.env.LINE_LIFF_URL,
      async () => new Response(null, { status: 503 }),
    ),
  );
  let message;
  await groupNotifications(f.db, w, "t", f.env.LINE_LIFF_URL, async (_, o) => {
    message = o.body;
    return new Response();
  });
  assert.match(message, /参加を申請/);
  assert.doesNotMatch(message, /共同会計/);
  assert.equal(
    f.scalar("select count(*) from line_group_deliveries where status='SENT'"),
    1,
  );
});
test("v06 T03,T05,T06,T07 複数会計の選択・公開・参加承認・閲覧専用", async (t) => {
  const f = await setup(t);
  const a = await f.create("グループ活動", true),
    b = await f.create("非公開農業会計", false);
  await f.webhook("message", { message: { type: "text", text: "/残高" } });
  assert.match(f.replies.at(-1).text, /会計を選/);
  assert.doesNotMatch(JSON.stringify(f.replies.at(-1)), /非公開農業/);
  await f.webhook("postback", { postback: { data: "select:" + a + ":/help" } });
  assert.match(JSON.stringify(f.replies.at(-1)), /select:.*残高/);
  const before = f.replies.length;
  await f.webhook(
    "postback",
    { postback: { data: "select:" + a + ":/残高" } },
    "B",
  );
  assert.equal(before, f.replies.length);
  const proof = await f.proof("JOIN", "bb", a);
  const join = await f.api("onboard/join", { proof }, "bb");
  assert.equal(join.status, 200);
  assert.equal((await f.api("onboard/join", { proof }, "bb")).status, 403);
  assert.equal((await f.api("dashboard", null, "bb", a)).status, 403);
  const member = f.scalar("SELECT id FROM members WHERE user='bob' AND w=?", a);
  assert.equal(
    (
      await f.api(
        "members/" + member + "/approve",
        { role: "VIEWER", expectedVersion: 1 },
        "aa",
        a,
      )
    ).status,
    200,
  );
  assert.equal((await f.api("viewer/balance", null, "bb", a)).status, 200);
  assert.equal((await f.api("viewer/balance", null, "bb", b)).status, 403);
  assert.equal(
    (await f.api("access-codes", { kind: "LINK" }, "bb", a)).status,
    403,
  );
});
test("v06 T09 実データ構造の復元・旧テーブル全行・金額・曖昧な親の移行停止", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "v06-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const f = await fixture(join(dir, "source"), 5);
  t.after(() => f.raw.close());
  await f.income();
  await f.submit();
  f.raw.exec(
    "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('a','g','north','ann',1);INSERT INTO line_group_policies(binding) VALUES('a')",
  );
  const tables = f.raw
    .prepare("select name from sqlite_master where type='table'")
    .all()
    .map((x) => x.name)
    .concat(["balances", "fund_reservations"]);
  const snapshot = (db) =>
    tables.map((n) => db.prepare("select * from " + n).all());
  const expected = snapshot(f.raw);
  const dest = join(dir, "copy");
  await backup(f.raw, dest);
  const restored = new DatabaseSync(dest);
  t.after(() => restored.close());
  restored.exec("PRAGMA foreign_keys=ON");
  const migration = readFileSync("migrations/0005_group_entry.sql", "utf8");
  restored.exec(migration);
  assert.deepEqual(snapshot(restored), expected);
  assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
  f.raw.exec(
    "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('b','h','north','ann',2)",
  );
  assert.throws(() => f.raw.exec(migration), /UNIQUE/);
  assert.equal(f.scalar("select count(*) from line_group_bindings"), 2);
});
test("v06 T10 Chromiumで作成申請・作成許可・参加・承認待ち・会員管理・選択を撮影", async (t) => {
  const f = await setup(t);
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const session = (value) =>
    ctx.addCookies([{ name: "__Host-session", value, url: f.base }]);
  await session("aa");
  const page = await ctx.newPage();
  page.setDefaultTimeout(5500);
  await page.route(f.base + "/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/config.json") return route.fulfill({ json: { liffId: "" } });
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
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      name,
    );
    if (process.env.CAPTURE_V06)
      await page.screenshot({
        path: "docs/review-v0.6/" + name + ".png",
        fullPage: true,
        mask: [page.locator("code")],
      });
  };
  const entry = (action) => f.base + "/?entry=" + f.entry + "&action=" + action;
  const guide = f.replies[0];
  await page.setContent(
    "<main lang='ja'><h1>初回案内 · BOT応答プレビュー</h1><p></p><nav></nav></main>",
  );
  await page.evaluate((guide) => {
    document.querySelector("p").textContent = guide.text;
    for (const { action } of guide.quickReply.items) {
      const b = document.createElement("button");
      b.textContent = action.label;
      document.querySelector("nav").append(b);
    }
  }, guide);
  await shot("bot-welcome-preview");
  await page.goto(entry("create"));
  await page.getByLabel("会計名", { exact: true }).fill("共同活動会計");
  await page.getByLabel("利用目的").fill("作業場の共同運営");
  await page.getByLabel("グループの参加案内で会計名を公開する").check();
  await shot("creation");
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  async function finish(user) {
    const text = await page.locator("code").innerText();
    await f.prove(text.slice(5), user);
    await click("本人確認後に確定");
  }
  await click("作成申請の本人確認");
  await finish("ann");
  await page.getByText(/運営者の許可待ち/).waitFor();
  await page.goto(f.base + "/?screen=platform");
  const form = page.locator("form").filter({
    has: page.getByRole("heading", { name: "共同活動会計 の作成を許可" }),
  });
  await form.locator("button").first().click();
  await click("確定する");
  await page.waitForFunction(() => !document.querySelector("dialog"));
  await page.goto(entry("create"));
  await click("許可された会計を作成");
  await finish("ann");
  await page.getByText("購入申請ルール", { exact: true }).waitFor();
  await f.create("農園会計", true);
  await session("bb");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(entry("join"));
  await page.getByRole("heading", { name: "農園会計" }).waitFor();
  await shot("selection-320");
  const card = page.locator("article").filter({
    has: page.getByRole("heading", { name: "共同活動会計", exact: true }),
  });
  await card.getByRole("button").click();
  await shot("join-proof");
  await finish("bob");
  await page.getByText(/承認待ちです/).waitFor();
  await shot("pending");
  await session("aa");
  await page.setViewportSize({ width: 1280, height: 900 });
  const w = f.scalar("select id from workspaces where name='共同活動会計'");
  await page.goto(f.base + "/?screen=members&b=" + w);
  await page.getByRole("heading", { name: "参加承認" }).waitFor();
  await shot("member-management");
});
test("v06 運営者の利用枠・版競合・一般代表者の個別許可と撤回", async (t) => {
  const f = await setup(t);
  const limits = {
    workspaces: 5,
    groups: 4,
    per_group: 3,
    members: 20,
    version: 1,
    representatives: true,
  };
  assert.equal((await f.api("onboard/limits", limits, "bb")).status, 403);
  const proof = await f.proof("CREATE", "bb");
  const { id } = await f.api(
    "onboard/request",
    { proof, name: "代表者の会計", purpose: "共同利用", mode: "TRIAL" },
    "bb",
  );
  assert.equal((await f.api("onboard/approve", { id })).status, 409);
  assert.equal((await f.api("onboard/limits", limits)).status, 200);
  assert.equal((await f.api("onboard/limits", limits)).status, 409);
  await f.approve(id);
  const c = await f.proof("CREATE", "bb", null, id);
  assert.equal(
    (
      await f.api("onboard/limits", {
        ...limits,
        version: 2,
        representatives: false,
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.api("onboard/create", { id, proof: c }, "bb")).status,
    403,
  );
  assert.equal(f.scalar("select count(*) from rollout_changes"), 2);
});
test("v06 同時参加・招待APIの迂回・本人向け状態と通知の宛先", async (t) => {
  const f = await setup(t),
    w = await f.create("非公開会計");
  const owner = f.scalar("select id from members where w=?", w);
  f.raw
    .prepare("insert into notification_links values(?,?,?,1)")
    .run(w, owner, "test-owner");
  const old = await f.api("access-codes", { kind: "INVITE" }, "aa", w);
  assert.equal(
    (await f.api("members/join", { invite: old.code }, "bb", w)).status,
    403,
  );
  const proofs = await Promise.all([
    f.proof("JOIN", "bb", w),
    f.proof("JOIN", "bb", w),
  ]);
  const result = await Promise.all(
    proofs.map((proof) => f.api("onboard/join", { proof }, "bb")),
  );
  assert.equal(result.filter((x) => x.status === 200).length, 1);
  assert.equal(
    f.scalar("select count(*) from deliveries where recipient='test-owner'"),
    1,
  );
  const account = (await f.api("onboard/entry/" + f.entry, null, "bb"))
    .accounts[0];
  assert.equal(account.name, null);
  assert.equal(account.status, "PENDING");
  f.raw
    .prepare("update members set status='REJECTED' where w=? and user='bob'")
    .run(w);
  assert.equal(
    (
      await f.api(
        "onboard/join",
        { proof: await f.proof("JOIN", "bb", w) },
        "bb",
      )
    ).status,
    409,
  );
});
test("v06 停止と再開をまたぐ確認文・異なるProvider・失効済みbindingを拒否", async (t) => {
  const f = await setup(t),
    w = await f.create("試験");
  const c = await f.api(
    "onboard/challenge",
    { entry: f.entry, kind: "JOIN", binding: w },
    "bb",
  );
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "other";
  await f.prove(c.code, "bob");
  assert.equal(
    f.scalar(
      "select count(*) from group_challenges where id=? and verified is not null",
      c.id,
    ),
    0,
  );
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "line";
  await f.prove(c.code, "bob");
  f.raw.prepare("update workspace_settings set enabled=0 where w=?").run(w);
  f.raw.prepare("update workspace_settings set enabled=1 where w=?").run(w);
  assert.equal(
    (await f.api("onboard/join", { proof: c.id }, "bb")).status,
    403,
  );
  const id = await f.proof("JOIN", "bb", w);
  f.raw
    .prepare("update line_group_bindings set ended_at=? where id=?")
    .run(Date.now(), w);
  assert.equal((await f.api("onboard/join", { proof: id }, "bb")).status, 403);
});
test("v06 公開名の撤回と親を共有する会計の独立したルール・残高", async (t) => {
  const f = await setup(t),
    a = await f.create("共同会計", true),
    b = await f.create("別会計", false);
  const opts = {
    expectedVersion: 1,
    scopes: [],
    topics: ["workspace.created"],
    publishName: false,
  };
  assert.equal(
    (await f.api("line-groups/" + b + "/group-policy", opts, "aa", a)).status,
    409,
  );
  assert.equal(
    (await f.api("line-groups/" + a + "/group-policy", opts, "aa", a)).status,
    200,
  );
  assert.equal(
    (await f.api("onboard/entry/" + f.entry, null, "bb")).accounts.filter(
      (x) => x.name,
    ).length,
    0,
  );
  const account = (kind) =>
    f.scalar("select id from accounts where w=? and kind=? limit 1", a, kind);
  assert.equal(
    (
      await f.api(
        "incomes",
        {
          description: "会費",
          category: "会費",
          amount: 2500,
          occurredAt: "2026-12-01T00:00:00Z",
          paymentAccountId: account("FUND"),
          incomeAccountId: account("INCOME"),
        },
        "aa",
        a,
      )
    ).status,
    200,
  );
  assert.equal(
    f.scalar(
      "select sum(balance) from balances where w=? and account in(select id from accounts where w=? and kind='FUND')",
      a,
      a,
    ),
    2500,
  );
  assert.equal(f.scalar("select count(*) from entries where w=?", b), 0);
  f.raw
    .prepare("update workspaces set policy=? where id=?")
    .run(JSON.stringify({ version: 1 }), a);
  assert.equal(f.scalar("select policy from workspaces where id=?", b), null);
});
