import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
import { linkAction } from "../packages/group-admin/src/index.ts";
import { portal } from "../packages/portal/src/index.ts";
import { groupNotifications } from "../packages/notification/src/index.ts";
import { deliver } from "../apps/jobs/src/index.ts";
import { upload } from "../packages/workflows/src/index.ts";
async function setup() {
  const f = await fixture();
  async function api(
    path,
    body,
    token = "aa",
    w = "north",
    key = crypto.randomUUID(),
  ) {
    const r = await handle(
      new Request("https://test.local/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          origin: "https://test.local",
          "content-type": "application/json",
          cookie: "__Host-session=" + token,
          "X-Workspace-Id": w,
          "idempotency-key": key,
        },
        body: body && JSON.stringify(body),
      }),
      {},
      f.db,
    );
    return { status: r.status, data: await r.json() };
  }
  const issue = async (kind = "LINK", w = "north") =>
    (await api("access-codes", { kind }, "aa", w)).data;
  const p = portal(f.db, "line", "line");
  const receipt = (code, user = "ann", group = "C-test") =>
    p.receive(
      {
        subject: user,
        group,
        event: crypto.randomUUID(),
        timestamp: Date.now(),
      },
      code,
      "request",
    );
  const owner = await f.actor();
  const action = (id, op, actor = owner, name = "共同グループ") =>
    linkAction(f.db, actor, id, op, "request", "mock", async (url) =>
      Response.json({
        groupId: decodeURIComponent(new URL(url).pathname.split("/")[4]),
        groupName: name,
      }),
    );
  return { ...f, api, issue, receipt, action, p };
}
test("T01 運営者専用発行・一括初期化・同時再送・故障rollback", async () => {
  const f = await setup(),
    path = "platform/workspaces",
    body = { name: "レビュー拠点", mode: "TRIAL" };
  for (const [token, status] of [
    ["aa", 403],
    ["bb", 403],
    ["cc", 403],
    ["ff", 401],
  ])
    assert.equal((await f.api(path, body, token)).status, status);
  f.raw.exec("insert into platform_admins values('ann')");
  const res = await Promise.all([
    f.api(path, body, "aa", "", "same"),
    f.api(path, body, "aa", "", "same"),
  ]);
  assert.equal(res[0].status, 200);
  assert.deepEqual(...res);
  const id = res[0].data.id;
  assert.equal(f.scalar("select count(*) from accounts where w=?", id), 6);
  assert.equal(f.scalar("select role from members where w=?", id), "OWNER");
  assert.equal(f.scalar("select count(*) from entries where w=?", id), 0);
  assert.equal(f.scalar("select policy from workspaces where id=?", id), null);
  assert.equal(
    (await f.api(path, { ...body, name: "変更" }, "aa", "", "same")).status,
    409,
  );
  f.raw.exec(
    "create trigger fault before insert on accounts begin select raise(abort,'fault');end",
  );
  assert.equal((await f.api(path, body)).status, 500);
  assert.equal(f.scalar("select count(*) from workspaces"), 3);
  assert.equal(f.scalar("select count(*) from platform_requests"), 1);
});
test("T02 管理者と会計を分離し所属・個人証憑・招待を強制", async () => {
  const f = await setup();
  f.raw.exec(
    "insert into platform_admins values('ann'); delete from members where w='south' and user='ann'",
  );
  assert.equal((await f.api("platform/workspaces")).status, 200);
  assert.deepEqual(
    (await f.api("me")).data.memberships.map((x) => x.w),
    ["north"],
  );
  for (const route of [
    "dashboard",
    "evidence/unknown",
    "audit-logs",
    "policy",
    "transfers",
    "members",
    "line-groups",
    "exports/transactions.csv?month=2026-12",
  ])
    assert.equal((await f.api(route, null, "aa", "south")).status, 403);
  assert.equal((await f.api("members/join", {}, "aa", "south")).status, 403);
  const invite = await f.issue("INVITE");
  assert.equal(
    (await f.api("members/join", { invite: invite.code }, "aa", "south"))
      .status,
    403,
  );
  const issued = await f.api(
    "access-codes",
    { kind: "LINK" },
    "aa",
    "north",
    "same",
  );
  const replay = await f.api(
    "access-codes",
    { kind: "LINK" },
    "aa",
    "north",
    "same",
  );
  assert.equal(issued.data.id, replay.data.id);
  assert.equal(replay.data.code, null);
});
test("T04 コードは本人・拠点・グループに固定し一回だけ確定", async () => {
  const f = await setup(),
    { id, code } = await f.issue();
  assert.equal(await f.receipt(code, "bob"), false);
  assert.equal(
    await portal(f.db, "line", "other").receive(
      { subject: "ann", group: "C-test", timestamp: Date.now() },
      code,
      "x",
    ),
    false,
  );
  const attempts = await Promise.all([
    f.receipt(code),
    f.receipt(code, "ann", "C-other"),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  await assert.rejects(
    f.action(id, "inspect", await f.actor("ann", "south")),
    /PERMISSION/,
  );
  await assert.rejects(
    f.action(id, "inspect", await f.actor("bob")),
    /PERMISSION/,
  );
  await f.action(id, "inspect");
  await assert.rejects(
    f.action(id, "confirm", await f.actor(), "名前変更"),
    /VERSION_CONFLICT/,
  );
  const completed = await Promise.allSettled([
    f.action(id, "confirm"),
    f.action(id, "confirm"),
  ]);
  assert.equal(completed.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(f.scalar("select count(*) from line_group_bindings"), 1);
  assert.equal(f.scalar("select scopes from line_group_policies"), "[]");
  assert.equal(f.scalar("select topics from line_group_policies"), "[]");
  assert.equal(await f.receipt(code), false);
  assert.doesNotMatch(
    JSON.stringify(f.raw.prepare("select * from audit").all()),
    new RegExp(code),
  );
  assert.equal(
    (await f.api("line-groups", { groupId: "C-other" })).status,
    404,
  );
  assert.equal((await f.api("line-group-candidates")).status, 404);
});
test("T04 期限・取消・退出・権限失効・在籍不明は連携不可", async () => {
  for (const condition of ["expired", "cancel", "leave", "revoke", "missing"]) {
    const f = await setup(),
      { id, code } = await f.issue();
    await f.receipt(code);
    await f.action(id, "inspect");
    if (condition === "expired")
      f.raw.exec("update access_codes set expires=unixepoch()-1");
    if (condition === "cancel") await f.action(id, "cancel");
    if (condition === "leave")
      await f.p.departed("C-test", Date.now(), "leave", "r");
    if (condition === "revoke") {
      f.raw.exec(
        "update members set role='OPERATOR' where w='north' and id='ann';update members set role='OWNER' where w='north' and id='ann'",
      );
    }
    if (condition === "missing") {
      const a = await f.actor();
      await assert.rejects(
        linkAction(
          f.db,
          a,
          id,
          "confirm",
          "r",
          "t",
          async () => new Response(null, { status: 403 }),
        ),
        /PERMISSION/,
      );
    } else
      await assert.rejects(
        f.action(id, "confirm"),
        /PERMISSION|VERSION_CONFLICT/,
      );
    assert.equal(f.scalar("select count(*) from line_group_bindings"), 0);
    f.raw.close();
  }
});
test("T03/T07 停止は閲覧・会計・招待・BOT・配送を遮断し再開後も旧配送を破棄", async () => {
  const f = await setup();
  f.raw.exec("insert into platform_admins values('ann')");
  const c = await f.issue();
  await f.receipt(c.code);
  await f.action(c.id, "inspect");
  await f.action(c.id, "confirm");
  await f.run("group-policy", c.id, {
    expectedVersion: 1,
    scopes: ["balance"],
    topics: ["purchase.submitted"],
  });
  f.raw.exec(
    "insert into notification_links values('north','ann','test-contact',1)",
  );
  await f.submit();
  const event = f.scalar("select event from line_group_deliveries");
  const next = await f.issue();
  assert.equal(
    (
      await f.api("platform/workspaces/north/status", {
        expectedVersion: 0,
        enabled: false,
      })
    ).status,
    200,
  );
  assert.equal((await f.api("dashboard")).status, 403);
  assert.equal((await f.api("dashboard", null, "aa", "south")).status, 200);
  assert.equal(
    (await f.api("exports/transactions.csv?month=2026-01")).status,
    403,
  );
  assert.equal((await f.api("incomes", {})).status, 403);
  assert.equal((await f.api("portal/" + c.id)).status, 403);
  assert.equal(
    await f.p.read(
      { group: "C-test", subject: "ann", timestamp: Date.now() },
      "balance",
      "r",
    ),
    null,
  );
  assert.equal(await f.receipt(next.code), false);
  const sent = async () => {
    assert.fail("stale delivery");
  };
  for (const enabled of [false, true]) {
    if (enabled)
      assert.equal(
        (
          await f.api("platform/workspaces/north/status", {
            expectedVersion: 1,
            enabled: true,
          })
        ).status,
        200,
      );
    await deliver(f.db, event, "t", sent);
    await groupNotifications(f.db, event, "t", "https://test.local", sent);
  }
  assert.equal((await f.api("dashboard")).status, 200);
  assert.equal(await f.receipt(next.code), false);
  assert.equal(f.scalar("select count(*) from purchases"), 1);
});
test("T05 同時要求・別送信者・全体の上限と重複排除", async () => {
  const f = await setup();
  const window = Math.floor(Date.now() / 60000) * 60 + 10;
  f.raw.function("unixepoch", () => BigInt(window));
  const attempt = (id, g, u) => f.p.claim(String(id), g, u, "req");
  assert.equal(
    (
      await Promise.all([attempt("dup", "g", "u"), attempt("dup", "g", "u")])
    ).filter(Boolean).length,
    1,
  );
  const accepted = await Promise.all(
    Array.from({ length: 70 }, (_, i) => attempt("g" + i, "G", "u" + i)),
  );
  assert.equal(accepted.filter(Boolean).length, 60);
  const all = await Promise.all(
    Array.from({ length: 245 }, (_, i) => attempt("x" + i, "G" + i, "U" + i)),
  );
  assert.equal(all.filter(Boolean).length, 239);
});
test("T09 証憑クォータは拠点単位・同一キーの再送は一件", async () => {
  const f = await setup(),
    a = await f.actor(),
    buffer = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]).buffer;
  const bucket = { put: async () => {} },
    run = (actor, key) =>
      upload(f.db, bucket, actor, key, buffer, "r", undefined, {
        bytes: 9,
        files: 1,
        hourly: 1,
      });
  const [first, again] = await Promise.all([run(a, "k"), run(a, "k")]);
  assert.deepEqual(first, again);
  await assert.rejects(run(a, "another"), /RATE_LIMITED/);
  await run(await f.actor("ann", "south"), "another");
});
test("T06 JST年境界・売上取消・会費・立替と精算の日別損益", async () => {
  const f = await setup();
  f.raw.exec(
    `UPDATE workspaces SET policy=json_set(policy,'$.reversalMembers',json_array('ann'),'$.reserveMode','HOLD_ADVANCES','$.advance',json('{"liability":"pay","limit":90000,"settlers":["ann"]}'))`,
  );
  const income = (amount, category, occurredAt) =>
    f.run("income", "", {
      amount,
      category,
      description: category,
      occurredAt,
      paymentAccountId: "cash",
      incomeAccountId: "sales",
    });
  const sale = await income(500, "売上", "2025-12-31T14:59:59Z");
  await income(100000, "会費", "2025-12-31T15:00:00Z");
  await f.run("reverse", sale.id, {
    reason: "訂正",
    occurredAt: "2026-01-01T00:00:00Z",
  });
  const p = await f.submit();
  await f.vote(p);
  await f.run("complete", p, {
    ...f.complete,
    paymentMethod: "ADVANCE",
    paymentAccountId: "pay",
  });
  await f.run("settle", f.scalar("select e from advances"), {
    occurredAt: "2026-01-03T12:00:00Z",
  });
  const daily = (await f.api("history/calendar?month=2026-01")).data;
  assert.deepEqual(
    daily.map((x) => [x.day, x.sales, x.income, x.expense, x.net]),
    [
      ["2026-01-01", -500, 99500, 0, 99500],
      ["2026-01-02", 0, 0, 65000, -65000],
      ["2026-01-03", 0, 0, 0, 0],
    ],
  );
  assert.equal(
    daily.reduce((s, r) => s + r.net, 0),
    (await f.api("summary/monthly?month=2026-01")).data[0].net,
  );
});
test("T04 兼任オーナーの2拠点が同一グループを同時確定しても一方だけ成立", async () => {
  const f = await setup(),
    north = await f.issue(),
    south = await f.issue("LINK", "south"),
    actors = await Promise.all(
      ["north", "south"].map((w) => f.actor("ann", w)),
    );
  for (const [i, code] of [north, south].entries()) {
    assert.equal(await f.receipt(code.code), true);
    await f.action(code.id, "inspect", actors[i]);
  }
  const attempts = await Promise.allSettled(
    [north, south].map((c, i) => f.action(c.id, "confirm", actors[i])),
  );
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(f.scalar("select count(*) from line_group_bindings"), 1);
  assert.equal(
    f.scalar("select count(*) from access_codes where state='USED'"),
    1,
  );
});
test("T09 発行回数・期限境界・名取得失敗時の在籍確認", async () => {
  const f = await setup();
  for (let i = 0; i < 10; i++) assert.ok((await f.issue()).code);
  assert.equal((await f.api("access-codes", { kind: "LINK" })).status, 429);
  assert.equal(
    f.scalar("select count(*) from access_codes where state='ISSUED'"),
    1,
  );
  const c = await f.issue("LINK", "south"),
    owner = await f.actor("ann", "south");
  await f.receipt(c.code);
  const lookup = async (url) =>
    url.endsWith("/summary")
      ? new Response(null, { status: 503 })
      : Response.json({ count: 2 });
  await linkAction(f.db, owner, c.id, "inspect", "r", "mock", lookup);
  assert.equal(f.scalar("select name from access_codes where id=?", c.id), "");
  await linkAction(f.db, owner, c.id, "confirm", "r", "mock", lookup, "");
  assert.equal(f.scalar("select w from line_group_bindings"), "south");
});
test("T02 解除後に別拠点へ連携しても過去の管理画面に新名称が漏れない", async () => {
  const f = await setup();
  for (const [w, name] of [
    ["north", "北名称"],
    ["south", "南名称"],
  ]) {
    const c = await f.issue("LINK", w),
      actor = await f.actor("ann", w);
    assert.equal(await f.receipt(c.code), true);
    for (const action of ["inspect", "confirm"])
      await f.action(c.id, action, actor, name);
    if (w === "north") await f.run("unbind", c.id, { expectedVersion: 1 });
  }
  for (const [w, name] of [
    ["north", "北名称"],
    ["south", "南名称"],
  ])
    assert.deepEqual(
      (await f.api("line-groups", undefined, "aa", w)).data.map((x) => x.name),
      [name],
    );
});
