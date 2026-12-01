import { groupNotifications } from "../packages/notification/src/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./v07-support.mjs";
test("A01 A02 会計だけに応答・グループ案内・許可不要・原子的な作成と再送", async (t) => {
  const f = await setup(t);
  await f.hook("join");
  for (const s of [
    "/help",
    "会計確認 abc",
    " 会計",
    "会計です",
    "会計メニュー",
  ])
    await f.hook("message", "A", s);
  assert.equal(f.replies.length, 1);
  await f.hook("message", "A", "会計", "same");
  await f.hook("message", "A", "会計", "same");
  assert.equal(f.replies.length, 2);
  assert.equal(f.replies[0].quickReply.items.length, 1);
  assert.deepEqual(f.replies[0], f.replies[1]);
  const body = {
    name: "イベント",
    kind: "PERIOD",
    start: "2026-02-30",
    end: "2026-03-01",
  };
  assert.equal((await f.api("group/accounts", body)).status, 400);
  const input = { name: "作業場", kind: "REGULAR" };
  f.raw.exec(
    "CREATE TRIGGER fault BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'fail'); END;",
  );
  assert.equal((await f.api("group/accounts", input)).status, 500);
  assert.equal(f.scalar("select count(*) from service_creations"), 0);
  f.raw.exec("DROP TRIGGER fault");
  const r = await Promise.all(
    [1, 2].map(() => f.api("group/accounts", input, "aa", "", f.entry, "key")),
  );
  assert.deepEqual(r[0], r[1]);
  assert.equal(r[0].status, 200);
  const w = r[0].data.workspace;
  assert.equal(f.scalar("select role from members where w=?", w), "OWNER");
  assert.equal(f.scalar("select count(*) from entries where w=?", w), 0);
  assert.equal(f.scalar("select count(*) from outbox where w=?", w), 1);
});
test("A03 A04 A05 所属を再検証し会計・操作ごとに許可・旧経路拒否", async (t) => {
  const f = await setup(t),
    w = await f.create("公開"),
    d = await f.create("他会計");
  await f.hook("join", "B");
  const b = new URL(
    f.replies.at(-1).quickReply.items[0].action.uri,
  ).searchParams.get("entry");
  assert.equal((await f.api("dashboard", null, "aa", w, b)).status, 403);
  assert.equal((await f.api("me", null, "bb", "", b)).status, 403);
  for (const path of [
    "platform/workspaces",
    "onboard/limits",
    "onboard/approve",
    "onboard/challenge",
    "access-codes",
    "members/join",
  ])
    assert.equal((await f.api(path, {})).status, 404);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await f.api("group/join", { binding: f.binding(w) }, "bb")).status,
      200,
    );
  assert.equal((await f.api("viewer/monthly", null, "bb", w)).status, 403);
  const m = f.scalar("select id from members where w=? and user='bob'", w);
  assert.equal(
    (
      await f.api(
        "members/" + m + "/approve",
        { expectedVersion: 1, role: "MEMBER", operations: ["overview"] },
        "aa",
        w,
      )
    ).status,
    200,
  );
  assert.equal((await f.api("viewer/monthly", null, "bb", w)).status, 200);
  for (const [route, body, target] of [
    ["incomes", {}, w],
    ["audit-logs", null, w],
    ["viewer/balance", null, d],
    ["evidence/guess", null, w],
  ])
    assert.equal((await f.api(route, body, "bb", target)).status, 403);
  f.users.delete("A/bob");
  assert.equal((await f.api("me", null, "bb")).status, 403);
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "other";
  assert.equal((await f.api("dashboard", null, "aa", w)).status, 403);
  f.env.LINE_SAME_PROVIDER_LOGIN_CHANNEL = "line";
  await f.hook("leave");
  assert.equal((await f.api("me")).status, 403);
});
test("A06 JSTの期間・終了条件・終了後も履歴を保存", async (t) => {
  const f = await setup(t),
    w = await f.create("祭", "aa", {
      kind: "PERIOD",
      start: "2099-01-01",
      end: "2099-02-01",
    });
  assert.equal((await f.api("lifecycle", null, "aa", w)).data.phase, "DRAFT");
  assert.equal((await f.api("incomes", {}, "aa", w)).status, 403);
  f.raw
    .prepare("update account_lifecycle set start_day='2000-01-01' where w=?")
    .run(w);
  await f.seed(w, 100);
  f.raw
    .prepare("update account_lifecycle set end_day='2001-01-01' where w=?")
    .run(w);
  assert.equal(
    (await f.api("lifecycle", null, "aa", w)).data.phase,
    "SETTLING",
  );
  assert.equal(
    (await f.api("lifecycle", { state: "CLOSED", version: 1 }, "aa", w)).status,
    409,
  );
  const empty = await f.create("空");
  assert.equal(
    (await f.api("lifecycle", { state: "SETTLING", version: 1 }, "aa", empty))
      .status,
    200,
  );
  assert.equal(
    (await f.api("lifecycle", { state: "CLOSED", version: 2 }, "aa", empty))
      .status,
    200,
  );
  assert.equal((await f.api("audit-logs", null, "aa", empty)).status, 200);
  for (const path of [
    "incomes",
    "members/x/approve",
    "evidence",
    "settlements",
    "lifecycle",
  ])
    assert.equal((await f.api(path, {}, "aa", empty)).status, 403);
});
test("A07 A08 別オーナー同意・同一主体の確認・双方の仕訳と監査を一括確定", async (t) => {
  const f = await setup(t),
    w = await f.create("イベント"),
    d = await f.create("運営", "bb");
  await f.seed(w, 45);
  const payload = f.proposal(w, d);
  assert.equal(
    (await f.api("settlements", { ...payload, sameEntity: false }, "aa", w))
      .status,
    400,
  );
  assert.equal(
    (
      await f.api(
        "settlements",
        { ...payload, classification: "EXTERNAL" },
        "aa",
        w,
      )
    ).status,
    409,
  );
  const r = await f.api("settlements", payload, "aa", w);
  assert.equal(r.status, 200, JSON.stringify(r));
  const id = r.data.id;
  const accept = { fund: f.fund(d), sameEntity: true, entity: payload.entity };
  assert.equal(
    (await f.api("settlements/" + id + "/accept", accept, "aa", d)).status,
    403,
  );
  assert.equal(
    (
      await f.api(
        "settlements/" + id + "/accept",
        { ...accept, entity: "別団体" },
        "bb",
        d,
      )
    ).status,
    403,
  );
  f.users.delete("A/ann");
  assert.equal(
    (await f.api("settlements/" + id + "/accept", accept, "bb", d)).status,
    403,
  );
  f.users.add("A/ann");
  f.raw
    .prepare(
      "CREATE TRIGGER fault BEFORE INSERT ON settlement_lines WHEN NEW.w='" +
        d +
        "' BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    .run();
  assert.equal(
    (await f.api("settlements/" + id + "/accept", accept, "bb", d)).status,
    500,
  );
  assert.equal(
    f.scalar("select count(*) from entries where source='INTERACCOUNT'"),
    0,
  );
  f.raw.exec("DROP TRIGGER fault");
  const results = await Promise.all(
    [1, 2].map(() => f.api("settlements/" + id + "/accept", accept, "bb", d)),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    [200, 200],
  );
  assert.equal(f.scalar("select count(*) from settlement_lines"), 2);
  assert.equal(
    f.scalar(
      "select balance from balances where w=? and account=?",
      w,
      f.fund(w),
    ),
    0,
  );
  assert.equal(
    f.scalar(
      "select balance from balances where w=? and account=?",
      d,
      f.fund(d),
    ),
    45,
  );
  const month = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  assert.equal(
    (await f.api("summary/monthly?month=" + month, null, "bb", d)).data[0]
      .income,
    0,
  );
  const mv = (await f.api("reports/movements?month=" + month, null, "bb", d))
    .data[0];
  assert.deepEqual(
    [mv.counterparty, mv.note, mv.principal, mv.surplus],
    ["イベント", "イベント精算", 10, 35],
  );
  const rev = await f.api(
    "settlements/" + id + "/reverse",
    { entity: payload.entity, sameEntity: true, note: "取消" },
    "bb",
    d,
    f.entry,
    "undo",
  );
  assert.equal(rev.status, 200);
  assert.equal(
    (
      await f.api(
        "settlements/" + rev.data.id + "/accept",
        { ...accept, fund: f.fund(w) },
        "aa",
        w,
      )
    ).status,
    200,
  );
  assert.deepEqual(
    await f.api(
      "settlements/" + id + "/reverse",
      { entity: payload.entity, sameEntity: true, note: "取消" },
      "bb",
      d,
      f.entry,
      "undo",
    ),
    rev,
  );
  assert.equal(
    f.scalar(
      "select balance from balances where w=? and account=?",
      w,
      f.fund(w),
    ),
    45,
  );
});
test("A07 兼任OWNERは一操作・残高不足と二重確定を拒否", async (t) => {
  const f = await setup(t),
    w = await f.create("左"),
    d = await f.create("右"),
    body = f.proposal(w, d, { destinationFund: f.fund(d) });
  assert.equal((await f.api("settlements", body, "aa", w)).status, 409);
  await f.seed(w, 45);
  const results = await Promise.all(
    [1, 2].map(() => f.api("settlements", body, "aa", w, f.entry, "single")),
  );
  assert.equal(results[0].status, 200, JSON.stringify(results));
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.scalar("select status from interaccount"), "POSTED");
  assert.equal(f.scalar("select count(*) from settlement_lines"), 2);
});
test("既存の未連携会計は旧OWNERが選択して初めて連携される", async (t) => {
  const f = await setup(t);
  assert.equal((await f.api("group/recover", null, "bb")).data.length, 0);
  assert.ok((await f.api("group/recover")).data.some((x) => x.id === "north"));
  assert.equal(
    (await f.api("group/recover", { workspace: "north" }, "bb")).status,
    403,
  );
  assert.equal(
    (await f.api("group/recover", { workspace: "north" })).status,
    200,
  );
  assert.equal(
    (await f.api("group/recover", { workspace: "north" })).status,
    403,
  );
  assert.equal(
    f.scalar("select count(*) from audit where action='legacy.group-linked'"),
    1,
  );
});
test("作成頻度の上限後も同一要求の再送は既存会計を返す", async (t) => {
  const f = await setup(t);
  const b = { name: "会計", kind: "REGULAR" };
  const first = await f.api("group/accounts", b, "aa", "", f.entry, "first");
  for (let i = 0; i < 4; i++) await f.create("会計" + i);
  assert.equal((await f.api("group/accounts", b)).status, 429);
  assert.deepEqual(
    await f.api("group/accounts", b, "aa", "", f.entry, "first"),
    first,
  );
});
test("参加通知は非公開名を伏せ、再送と退出後の配信を抑止する", async (t) => {
  const f = await setup(t),
    w = await f.create("秘密の名前", "aa", { publish: false });
  const event = f.scalar("select id from outbox where w=?", w),
    messages = [];
  const send = async (url, options) => {
    messages.push(JSON.parse(options.body));
    return new Response();
  };
  const notify = async (id) =>
    groupNotifications(f.db, id, "token", f.env.LINE_LIFF_URL, send);
  await notify(event);
  await notify(event);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, "A");
  assert.ok(!JSON.stringify(messages[0]).includes("秘密の名前"));
  const button = messages[0].messages[0].contents.body.contents[1];
  assert.equal(
    new URL(button.action.uri).searchParams.get("account"),
    f.binding(w),
  );
  const second = await f.create("別会計");
  await f.hook("leave");
  await notify(f.scalar("select id from outbox where w=?", second));
  assert.equal(messages.length, 1);
});
