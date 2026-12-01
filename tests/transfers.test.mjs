import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fixture } from "./support.mjs";
import { handle, bindForHTTP, stubLine } from "./line-fixture.mjs";
globalThis.fetch = stubLine;
import { execute } from "../packages/workflows/src/index.ts";
const policy = {
  eligible: ["bob"],
  required: 1,
  self: false,
  execute: ["ann"],
  cancel: ["ann"],
  noVote: "RECORD_ONLY",
  evidenceRequired: false,
};
const input = {
  src: "cash",
  dst: "bank",
  amount: 80,
  planned: "2026-01-01",
  purpose: "預け入れ",
  note: "",
};
const actual = {
  expectedVersion: 2,
  actualAmount: 80,
  occurredAt: "2026-01-31T15:00:00Z",
  evidenceIds: [],
};
async function setup() {
  const f = await fixture();
  bindForHTTP(f);
  f.raw.exec("insert into accounts values('north','bank','銀行預金','FUND',1)");
  await f.income(100);
  const configure = (src, p = policy, v = 0) =>
    f.run("transfer-rule", "", { src, policy: p, expectedVersion: v });
  const submit = async (b = input) =>
    (await f.run("transfer-submit", "", b)).id;
  const vote = (id, user = "bob", v = 1) =>
    f.run("transfer-vote", id, { decision: "YES", expectedVersion: v }, user);
  const query = async (route, w = "north") => {
    const r = await handle(
      new Request("https://local/api/" + route, {
        headers: {
          cookie: "__Host-session=aa",
          "X-Workspace-Id": w,
          "X-Group-Entry": "entry-" + w,
        },
      }),
      {},
      f.db,
    );
    assert.equal(r.status, 200);
    return r.json();
  };
  return { ...f, configure, submitTransfer: submit, voteTransfer: vote, query };
}
test("TR 申請条件・移動元別ルール・他拠点・権限・スナップショット", async () => {
  const f = await setup();
  await assert.rejects(f.submitTransfer(), /POLICY_UNCONFIGURED/);
  await assert.rejects(
    f.run(
      "transfer-rule",
      "",
      { src: "cash", policy, expectedVersion: 0 },
      "bob",
    ),
    /PERMISSION_DENIED/,
  );
  await f.configure("cash");
  for (const changes of [
    { dst: "cash" },
    { dst: "missing" },
    { dst: "sales" },
    { amount: -2 },
    { amount: 2.1 },
    { amount: Number.MAX_SAFE_INTEGER + 1 },
    { planned: "2026-02-30" },
  ])
    await assert.rejects(
      f.submitTransfer({ ...input, ...changes }),
      /INVALID_INPUT/,
    );
  f.raw.exec("update accounts set active=0 where id='bank'");
  await assert.rejects(f.submitTransfer(), /INVALID_INPUT/);
  f.raw.exec("update accounts set active=1 where id='bank'");
  const id = await f.submitTransfer();
  await f.configure("cash", { ...policy, eligible: ["ann"], self: true }, 1);
  await assert.rejects(f.voteTransfer(id, "ann"), /PERMISSION_DENIED/);
  await assert.rejects(
    execute(
      f.db,
      await f.actor("bob", "south"),
      "transfer-vote",
      id,
      { expectedVersion: 1, decision: "YES" },
      "cross",
      "test",
    ),
    /RESOURCE_NOT_FOUND/,
  );
  await assert.rejects(
    f.run("transfer-execute", id, { ...actual, expectedVersion: 1 }),
    /INVALID_STATE_TRANSITION/,
  );
  await f.voteTransfer(id);
  await assert.rejects(
    f.run("transfer-execute", id, actual, "bob"),
    /PERMISSION_DENIED/,
  );
  await assert.rejects(
    f.run("transfer-execute", id, { ...actual, actualAmount: 81 }),
    /APPROVAL_REQUIRED/,
  );
  assert.equal(
    (await f.query("dashboard")).find((x) => x.id === "cash").reserved,
    80,
  );
  await f.run("transfer-cancel", id, {
    reason: "予定変更",
    expectedVersion: 2,
  });
  assert.equal(f.scalar("select count(*) from fund_reservations"), 0);
  assert.equal(f.scalar("select count(*) from entries"), 1);
});
test("TR 購入と移動の競合・不足時の投票・取消後の再試行", async () => {
  const f = await setup();
  await f.configure("cash");
  const id = await f.submitTransfer(),
    purchase = await f.submit(80);
  await Promise.allSettled([f.vote(purchase), f.voteTransfer(id)]);
  assert.equal(f.scalar("select sum(amount) from fund_reservations"), 80);
  const t = await f.query("transfers/" + id);
  if (t.status === "PENDING") {
    assert.equal(t.yesCount, 0);
    await f.run("cancel", purchase, {
      expectedVersion: 2,
      reason: "INPUT_ERROR",
    });
    await f.voteTransfer(id);
  } else {
    assert.equal(
      f.scalar("select status from purchases where id=?", purchase),
      "PENDING",
    );
  }
  assert.equal(f.scalar("select sum(amount) from fund_reservations"), 80);
});
test("TR 双方向・二重実行・逆仕訳・総資産と月次収支不変", async () => {
  const f = await setup();
  await f.configure("cash");
  await f.configure("bank");
  for (const [src, dst] of [
    ["cash", "bank"],
    ["bank", "cash"],
  ]) {
    const id = await f.submitTransfer({ ...input, src, dst });
    await f.voteTransfer(id);
    await Promise.all([
      f.run("transfer-execute", id, actual, "ann", "repeat"),
      f.run("transfer-execute", id, actual, "ann", "repeat"),
    ]);
    await assert.rejects(
      f.run("transfer-execute", id, actual),
      /VERSION_CONFLICT|INVALID_STATE_TRANSITION/,
    );
    const entry = f.scalar("select entry from transfers where id=?", id);
    assert.deepEqual(
      f.raw
        .prepare("select account,side,amount from lines where e=? order by n")
        .all(entry)
        .map(Object.values),
      [
        [dst, "DEBIT", 80],
        [src, "CREDIT", 80],
      ],
    );
    assert.equal(
      (await f.query("dashboard")).reduce((n, r) => n + r.book, 0),
      100,
    );
    assert.equal(
      (await f.query("summary/monthly?month=2026-02"))[0].expense,
      0,
    );
    assert.equal((await f.query("summary/monthly?month=2026-02"))[0].income, 0);
  }
  f.raw.exec(
    "update workspaces set policy=json_set(policy,'$.reversalMembers',json_array('ann')) where id='north'",
  );
  const entry = f.scalar("select entry from transfers where src='bank'");
  const reversal = await f.run("reverse", entry, {
    occurredAt: actual.occurredAt,
    reason: "記録訂正",
  });
  assert.equal(
    f.scalar("select reversal from entries where id=?", reversal.id),
    entry,
  );
  assert.equal(
    f.scalar("select balance from balances where account='bank'"),
    80,
  );
});
test("TR 仕訳・証憑・承認予約・監査・outbox・冪等の一括rollback", async () => {
  const f = await setup();
  await f.configure("cash", { ...policy, evidenceRequired: true });
  const id = await f.submitTransfer();
  await f.voteTransfer(id);
  await assert.rejects(
    f.run("transfer-execute", id, actual),
    /EVIDENCE_REQUIRED/,
  );
  f.raw.exec(
    "insert into evidence values('north','receipt','k','sha','image/jpeg',10,'ann','now','FINAL'); CREATE TRIGGER fail_transfer AFTER INSERT ON outbox WHEN json_extract(NEW.event,'$.eventType')='transfer.executed' BEGIN SELECT RAISE(ABORT,'fault'); END;",
  );
  const counts = () =>
    [
      "entries",
      "lines",
      "audit",
      "outbox",
      "idempotency",
      "evidence_links",
      "fund_reservations",
    ].map((t) => f.scalar("select count(*) from " + t));
  const before = counts();
  await assert.rejects(
    f.run("transfer-execute", id, { ...actual, evidenceIds: ["receipt"] }),
    /fault/,
  );
  assert.deepEqual(counts(), before);
  assert.equal(f.scalar("select status from transfers"), "APPROVED");
});
test("HI JST月境界・未実行除外・1仕訳1件・勘定と範囲・日別ページング", async () => {
  const f = await setup();
  await f.configure("cash");
  const id = await f.submitTransfer();
  assert.deepEqual(await f.query("history/calendar?month=2026-02"), []);
  await f.voteTransfer(id);
  await f.run("transfer-execute", id, actual);
  for (let i = 0; i < 3; i++)
    await f.run("income", "", {
      paymentAccountId: "cash",
      incomeAccountId: "sales",
      amount: 1,
      description: "入金",
      category: "会費",
      occurredAt: actual.occurredAt,
    });
  const counts = await f.query("history/calendar?month=2026-02");
  assert.deepEqual(counts, [
    { day: "2026-02-01", count: 4, income: 3, expense: 0, net: 3, sales: 0 },
  ]);
  const days = await f.query(
    "history/day?day=2026-02-01&account=bank&kind=TRANSFER",
  );
  assert.equal(days.length, 1);
  assert.equal(days[0].ref, id);
  const a = await f.query("history/day?day=2026-02-01&limit=2"),
    b = await f.query("history/day?day=2026-02-01&limit=2&offset=2");
  assert.equal(new Set([...a, ...b].map((x) => x.id)).size, 4);
  for (const suffix of [
    "&from=2026-02-02",
    "&to=2026-01-31",
    "&account=unknown",
  ])
    assert.deepEqual(
      await f.query("history/calendar?month=2026-02" + suffix),
      [],
    );
  assert.deepEqual(await f.query("history/day?day=2026-02-02"), []);
  assert.deepEqual(await f.query("history/day?day=2026-02-01", "south"), []);
});
test("DB 旧購入予約と既存公開設定を追加マイグレーション前後で保持", () => {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001.sql", "0002_line_portal.sql"])
    db.exec(readFileSync("migrations/" + name, "utf8"));
  db.exec(
    "insert into workspaces values('w','w',null);insert into users values('u','p','s');insert into members values('w','m','u','OWNER','ACTIVE',1);insert into accounts values('w','a','a','FUND',1);insert into purchases values('w','p','m','item',1,'store','purpose',10,'APPROVED',2,'{}','now',null,null);insert into reservations values('w','p','a',10,'ACTIVE');insert into line_group_bindings(id,g,w,approved_by,approved_at) values('binding','g','w','m',1);insert into line_group_policies(binding,scopes) values('binding','[\"balance\"]')",
  );
  const tables = [
    "workspaces",
    "members",
    "accounts",
    "purchases",
    "reservations",
    "line_group_bindings",
    "line_group_policies",
  ];
  const snapshot = () =>
    tables.map((t) => db.prepare("select * from " + t).all());
  const before = snapshot();
  db.exec(readFileSync("migrations/0003_transfers.sql", "utf8"));
  assert.deepEqual(snapshot(), before);
  assert.equal(
    db.prepare("select amount from fund_reservations").get().amount,
    10,
  );
  assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
  db.close();
});
test("TR 反対票の終端条件は申請時の設定に従う", async () => {
  const f = await setup();
  for (const [i, mode, status] of [
    [0, "RECORD_ONLY", "PENDING"],
    [1, "REJECT_WHEN_IMPOSSIBLE", "REJECTED"],
  ]) {
    await f.configure("cash", { ...policy, noVote: mode }, i);
    const id = await f.submitTransfer();
    await f.run(
      "transfer-vote",
      id,
      { expectedVersion: 1, decision: "NO" },
      "bob",
    );
    assert.equal(
      f.scalar("select status from transfers where id=?", id),
      status,
    );
    assert.equal(f.scalar("select count(*) from fund_reservations"), 0);
    await assert.rejects(
      f.voteTransfer(id, "bob", 2),
      /INVALID_STATE_TRANSITION/,
    );
  }
});
test("TR 明細は出金・入金の両側で各一回まで配賦", async () => {
  const f = await setup();
  await f.configure("cash");
  const id = await f.submitTransfer();
  await f.voteTransfer(id);
  await f.run("transfer-execute", id, actual);
  const entry = f.scalar("select entry from transfers");
  f.raw.exec(
    "insert into evidence values('north','statement','k','digest','text/csv',10,'ann','now','FINAL')",
  );
  for (const [fund, sign] of [
    ["cash", -1],
    ["bank", 1],
  ]) {
    await f.run("import", "", {
      evidenceId: "statement",
      source: "test",
      externalAccountId: fund,
      rows: [1, 2].map((i) => ({
        externalId: String(i),
        amount: 80 * sign,
        merchant: "資金移動",
        occurredAt: actual.occurredAt,
        currency: "JPY",
      })),
    });
    const items = f.raw
      .prepare(
        "select id from statement_items where account=? order by external_id",
      )
      .all(fund);
    const match = (i) =>
      f.run("match", "", {
        statementId: items[i].id,
        entryId: entry,
        matchedAmount: 80,
        basis: "明細の出入金を確認",
        fundAccountId: fund,
      });
    await match(0);
    await assert.rejects(match(1), /INVALID_INPUT/);
  }
  assert.equal(f.scalar("select count(*) from matches"), 2);
  assert.equal(
    f.scalar("select count(*) from entries where source='TRANSFER'"),
    1,
  );
});
test("DB 旧Workerが移動予約を見落とした場合も購入予約と逆仕訳の競合を拒否", async () => {
  const f = await setup();
  await f.configure("cash");
  const t = await f.submitTransfer();
  await f.voteTransfer(t);
  const p = await f.submit(50);
  assert.throws(
    () =>
      f.raw
        .prepare(
          "insert into reservations values('north',?,'cash',50,'ACTIVE')",
        )
        .run(p),
    /INSUFFICIENT_AVAILABLE_FUNDS/,
  );
  const original = f.scalar("select id from entries where source='INCOME'");
  await assert.rejects(
    f.db.commit([
      {
        sql: "insert into entries values('north','legacy','REVERSAL',?,'NORMAL','ann','now','now','OPEN',?)",
        args: [original, original],
      },
      {
        sql: "insert into lines values('north','legacy',0,'sales','DEBIT',100,'JPY'),('north','legacy',1,'cash','CREDIT',100,'JPY')",
        args: [],
      },
      { sql: "update entries set status='POSTED' where id='legacy'", args: [] },
    ]),
    /INSUFFICIENT_AVAILABLE_FUNDS/,
  );
  assert.equal(f.scalar("select count(*) from entries"), 1);
});
