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
    p = portal(f.db),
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
    f.raw.exec(
      "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('binding','C1','north','ann',1);INSERT INTO line_group_policies(binding) VALUES('binding')",
    );
    return "binding";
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
    controller(raw, signature, cfg, portal(f.db), verifySignature, "r"),
    /PERMISSION_DENIED/,
  );
  assert.equal(f.scalar("select count(*) from line_webhook_events"), 0);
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
