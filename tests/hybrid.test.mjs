import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { issueCode, linkAction } from "../packages/group-admin/src/index.ts";
import { fixture } from "./support.mjs";
import { controller } from "../apps/line-bot/src/index.ts";
import { verifySignature } from "../packages/identity/src/index.ts";
import { portal } from "../packages/portal/src/index.ts";
import { groupNotifications } from "../packages/notification/src/index.ts";
import { handle } from "../apps/api/src/index.ts";
const cfg = {
  secret: "test-channel",
  accessToken: "fake",
  liff: "https://miniapp.line.me/123-test",
  destination: "bot",
};
async function setup() {
  const f = await fixture(),
    p = portal(f.db, "line", "line"),
    replies = [];
  async function event(text, opts = {}) {
    const e = {
      type: "message",
      timestamp: Date.now(),
      webhookEventId: crypto.randomUUID(),
      source: { type: "group", groupId: "C1", userId: "bob" },
      replyToken: "fake",
      message: { type: "text", text },
      ...opts,
    };
    const raw = new TextEncoder().encode(
      JSON.stringify({ destination: "bot", events: [e] }),
    );
    const signature = createHmac("sha256", cfg.secret)
      .update(raw)
      .digest("base64");
    await controller(
      raw,
      signature,
      cfg,
      p,
      verifySignature,
      "trace",
      async (_url, init) => {
        replies.push(JSON.parse(init.body).messages[0]);
        return new Response(null, { status: 200 });
      },
    );
  }
  async function bind() {
    const a = await f.actor(),
      issued = await issueCode(f.db, a, "LINK", "test");
    await event("会計連携 " + issued.code, {
      source: { type: "group", groupId: "C1", userId: "ann" },
    });
    assert.match(replies.pop().text, /受付/);
    const group = async () =>
      Response.json({ groupId: "C1", groupName: "テストグループ" });
    for (const op of ["inspect", "confirm"])
      await linkAction(f.db, a, issued.id, op, "test", "fake", group);
    return issued.id;
  }
  async function web(path, token = "aa", w = "north") {
    return handle(
      new Request("https://app.test/api/" + path, {
        headers: { cookie: "__Host-session=" + token, "X-Workspace-Id": w },
      }),
      {},
      f.db,
    );
  }
  return { ...f, event, bind, replies, web };
}
test("BOT01 不正な原文署名は受付・ログ・送信前に拒否", async () => {
  const f = await setup(),
    raw = new TextEncoder().encode('{"events":[]} ');
  const signature = createHmac("sha256", cfg.secret)
    .update(raw.slice(0, -1))
    .digest("base64");
  await assert.rejects(
    controller(
      raw,
      signature,
      cfg,
      portal(f.db, "line", "line"),
      verifySignature,
      "r",
    ),
    /PERMISSION_DENIED/,
  );
  assert.equal(f.scalar("select count(*) from line_webhook_events"), 0);
});
test("BOT02〜05 連携・本人・会員・公開範囲・同時再送を検証", async () => {
  const f = await setup();
  await f.income(43210);
  await f.event("/残高");
  assert.equal(f.replies.length, 0);
  const id = await f.bind();
  await f.event("/残高");
  assert.equal(f.replies.length, 1);
  assert.doesNotMatch(JSON.stringify(f.replies), /43,210|cash|bob/);
  await f.run("group-policy", id, {
    expectedVersion: 1,
    scopes: ["balance"],
    topics: [],
  });
  const opts = { webhookEventId: "duplicate" };
  await Promise.all([f.event("/残高", opts), f.event("/残高", opts)]);
  assert.equal(f.replies.length, 2);
  assert.match(JSON.stringify(f.replies.at(-1)), /43,210/);
  for (const userId of ["wait", "reader", "unknown", undefined])
    await f.event("/残高", {
      source: { type: "group", groupId: "C1", userId },
    });
  assert.equal(f.replies.length, 2);
  await f.event("/履歴");
  assert.doesNotMatch(JSON.stringify(f.replies.at(-1)), /43,210/);
  assert.equal(
    f.scalar("select count(*) from audit where action='bot.query'"),
    3,
  );
});
test("BOT06〜07 8コマンド、更新禁止、WebとBOTの共通集計、拠点分離", async () => {
  const f = await setup(),
    id = await f.bind();
  await f.income(12345);
  await f.submit();
  await f.run("group-policy", id, {
    expectedVersion: 1,
    scopes: ["balance", "recent", "monthly", "pending"],
    topics: [],
  });
  const before = f.scalar("select count(*) from entries"),
    p = f.scalar("select count(*) from purchases");
  for (const command of [
    "/help",
    "/残高",
    "/収支",
    "/履歴",
    "/承認待ち",
    "/購入申請",
    "/売上登録",
    "/会計",
  ])
    await f.event(command);
  assert.equal(f.replies.length, 8);
  const dashboard = await (await f.web("dashboard")).json();
  assert.match(
    JSON.stringify(f.replies[1]),
    new RegExp(dashboard[0].available.toLocaleString("ja-JP")),
  );
  for (const kind of ["monthly", "recent", "pending"]) {
    const response = await (await f.web("summary/" + kind)).json();
    const result = await portal(f.db, "line", "line").read(
      { group: "C1", subject: "bob", event: "x", timestamp: Date.now() },
      kind,
      "test",
    );
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), response);
  }
  await f.event("/購入確定");
  assert.equal(f.replies.length, 8);
  assert.equal(f.scalar("select count(*) from entries"), before);
  assert.equal(f.scalar("select count(*) from purchases"), p);
  await f.db.commit([
    {
      sql: "UPDATE members SET status='SUSPENDED' WHERE w='north' AND id='bob'",
      args: [],
    },
  ]);
  await f.event("/残高");
  assert.equal(f.replies.length, 8);
  assert.equal((await f.web("portal/" + id, "bb", "south")).status, 403);
  assert.equal((await f.web("dashboard", "bb", "south")).status, 200);
});
test("BOT08〜10 ディープリンク・オーナー限定・連携解除・再紐付け時の旧リンク", async () => {
  const f = await setup();
  await assert.rejects(f.run("bind", "", { groupId: "C1" }), /PERMISSION/);
  const id = await f.bind();
  await f.event("/購入申請");
  const url = new URL(f.replies.at(-1).contents.footer.contents[0].action.uri);
  assert.deepEqual([...url.searchParams.keys()], ["screen", "b"]);
  assert.equal(url.searchParams.get("screen"), "purchases");
  for (const [token, status] of [
    ["zz", 401],
    ["dd", 403],
    ["aa", 200],
  ])
    assert.equal((await f.web("portal/" + id, token)).status, status);
  await assert.rejects(
    f.run("unbind", id, { expectedVersion: 1 }, "bob"),
    /PERMISSION/,
  );
  await f.run("unbind", id, { expectedVersion: 1 });
  await f.event("/残高");
  assert.equal(f.replies.length, 1);
  assert.equal((await f.web("portal/" + id)).status, 403);
  const next = await f.bind();
  assert.notEqual(next, id);
  assert.equal((await f.web("portal/" + id)).status, 403);
});
test("BOT11 キュー配信障害・再送・通知設定解除・拠点間の誤配信防止", async () => {
  const f = await setup(),
    id = await f.bind();
  await f.run("group-policy", id, {
    expectedVersion: 1,
    scopes: [],
    topics: ["journal.posted"],
  });
  await f.income(9000);
  const e = f.scalar("select event from line_group_deliveries");
  const attempt = async () => new Response(null, { status: 503 });
  await assert.rejects(groupNotifications(f.db, e, "t", cfg.liff, attempt));
  assert.equal(
    f.scalar("select balance from balances where account='cash'"),
    9000,
  );
  const sent = [];
  const send = async (u, v) => {
    sent.push(JSON.parse(v.body));
    return new Response(null, { status: 200 });
  };
  await groupNotifications(f.db, e, "t", cfg.liff, send);
  await groupNotifications(f.db, e, "t", cfg.liff, send);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(JSON.stringify(sent), /9,000|9000/);
  await f.income(10);
  const e2 = f.scalar(
    "select event from line_group_deliveries where status='PENDING'",
  );
  await f.run("unbind", id, { expectedVersion: 2 });
  await groupNotifications(f.db, e2, "t", cfg.liff, send);
  assert.equal(sent.length, 1);
});
test("BOT13 乱用制限・退出・プロバイダー未確認は非公開", async () => {
  const f = await setup();
  await f.bind();
  for (let n = 0; n < 22; n++) await f.event("/会計");
  assert.equal(f.replies.length, 20);
  assert.equal(
    f.scalar(
      "select count(*) from line_webhook_events where outcome='LIMITED'",
    ),
    2,
  );
  assert.equal(
    await portal(f.db, "line", undefined).resolve({
      group: "C1",
      subject: "ann",
      timestamp: Date.now(),
    }),
    null,
  );
  await f.event("/help", { type: "leave" });
  await f.event("/会計", {
    source: { type: "group", groupId: "C1", userId: "ann" },
  });
  assert.equal(f.replies.length, 20);
});
test("BOT14 通知対象10種、照合一致は通知しない、撤回済み配送の復活を防止", async () => {
  const f = await setup(),
    id = await f.bind();
  const topics = [
    "purchase.submitted",
    "purchase.approved",
    "purchase.rejected",
    "purchase.cancelled",
    "purchase.completed",
    "journal.posted",
    "journal.reversed",
    "account.reconciled",
    "member.joined",
    "member.approve",
  ];
  await f.run("group-policy", id, { expectedVersion: 1, scopes: [], topics });
  const ins = f.raw.prepare("insert into outbox(id,w,event) values(?,?,?)");
  for (const topic of topics)
    ins.run(
      "sample-" + topic,
      "north",
      JSON.stringify({ eventType: topic, aggregateId: "missing" }),
    );
  assert.equal(
    f.scalar(
      "select count(*) from line_group_deliveries where event like 'sample-%'",
    ),
    9,
  );
  f.raw.exec(
    "insert into evidence values('north','proof','k','sha','text/csv',10,'ann','now','FINAL')",
  );
  await f.run("reconcile", "", {
    evidenceId: "proof",
    accountId: "cash",
    actualBalance: 20,
    asOf: "2026-01-01T00:00:00Z",
    reason: "実査",
  });
  assert.equal(f.scalar("select count(*) from line_group_deliveries"), 10);
  await f.run("group-policy", id, {
    expectedVersion: 2,
    scopes: [],
    topics: [],
  });
  await f.run("group-policy", id, { expectedVersion: 3, scopes: [], topics });
  assert.equal(
    f.scalar(
      "select count(*) from line_group_deliveries where status='PENDING'",
    ),
    0,
  );
});
test("BOT15 旧観測の遅延再送で退出済みグループの連携候補を作らない", async () => {
  const f = await setup(),
    t = Date.now(),
    source = { type: "group", groupId: "C2", userId: "ann" };
  await f.event("", {
    type: "leave",
    source,
    timestamp: t,
    webhookEventId: "leave-once",
  });
  await f.event("", {
    type: "leave",
    source,
    timestamp: t,
    webhookEventId: "leave-once",
  });
  await f.event("/help", { source, timestamp: t - 50 });
  assert.equal(
    f.scalar(
      "select count(*) from line_webhook_events where outcome='DEPARTED'",
    ),
    1,
  );
  await assert.rejects(
    f.run("bind", "", { groupId: "C2" }),
    /PERMISSION_DENIED/,
  );
});
test("v0.3 会計メニューの完全一致・タップ操作・非公開時の戻り口", async () => {
  const f = await setup(),
    id = await f.bind();
  await f.event("会計メニューについて相談");
  assert.equal(f.replies.length, 0);
  await f.event("会計メニュー");
  const menu = f.replies.at(-1),
    actions = menu.contents.body.contents
      .flatMap((part) => part.contents ?? [part])
      .filter((x) => x.type === "button")
      .map((x) => x.action);
  assert.deepEqual(
    actions
      .filter((x) => x.type === "message")
      .map((x) => x.text)
      .sort(),
    ["/残高", "/収支", "/履歴", "/承認待ち"].sort(),
  );
  for (const a of actions.filter((x) => x.type === "uri"))
    assert.equal(new URL(a.uri).searchParams.get("b"), id);
  assert.deepEqual(
    actions
      .filter((x) => x.type === "uri")
      .map((x) => new URL(x.uri).searchParams.get("screen")),
    ["incomes", "purchases", "purchases", "advances", "transfers", "dashboard"],
  );
  await f.event("/残高");
  assert.match(JSON.stringify(f.replies.at(-1)), /公開が設定されていません/);
  assert.doesNotMatch(JSON.stringify(f.replies.at(-1)), /帳簿|使用可能/);
  assert.deepEqual(
    menu.contents.body.contents
      .filter((x) => x.type === "text")
      .map((x) => x.text),
    ["会計メニュー", "確認する", "操作する"],
  );
  assert.equal(
    f.replies.at(-1).quickReply.items[0].action.text,
    "会計メニュー",
  );
});
test("BOT 移動通知は種別のみを公開し、同一拠点の該当申請を開く", async () => {
  const f = await setup(),
    binding = await f.bind();
  f.raw.exec(
    "insert into accounts values('north','bank','会員の秘密口座','FUND',1)",
  );
  await f.run("transfer-rule", "", {
    src: "cash",
    expectedVersion: 0,
    policy: {
      eligible: ["bob"],
      required: 1,
      self: false,
      noVote: "RECORD_ONLY",
      cancel: ["ann"],
      execute: ["ann"],
      evidenceRequired: false,
    },
  });
  await f.run("group-policy", binding, {
    expectedVersion: 1,
    scopes: ["pending"],
    topics: ["transfer.submitted"],
  });
  const t = await f.run("transfer-submit", "", {
    src: "cash",
    dst: "bank",
    amount: 87654,
    planned: "2026-01-01",
    purpose: "非公開の目的",
  });
  await f.event("/承認待ち");
  assert.match(JSON.stringify(f.replies.at(-1)), /資金移動 1件/);
  const event = f.scalar("select event from line_group_deliveries");
  const sent = [];
  const send = async (_, v) => {
    sent.push(JSON.parse(v.body));
    return new Response();
  };
  await groupNotifications(f.db, event, "token", cfg.liff, send);
  await groupNotifications(f.db, event, "token", cfg.liff, send);
  assert.equal(sent.length, 1);
  const msg = sent[0].messages[0];
  assert.equal(msg.altText, "資金移動の申請");
  assert.doesNotMatch(
    JSON.stringify(msg),
    /87654|87,654|秘密口座|非公開の目的/,
  );
  const url = new URL(
    msg.contents.body.contents.find((x) => x.type === "button").action.uri,
  );
  assert.equal(url.searchParams.get("screen"), "transfers");
  const path = "portal/" + binding + "?notice=" + event;
  assert.equal((await (await f.web(path)).json()).transferId, t.id);
  await f.run("unbind", binding, { expectedVersion: 2 });
  assert.equal((await f.web(path)).status, 403);
});
