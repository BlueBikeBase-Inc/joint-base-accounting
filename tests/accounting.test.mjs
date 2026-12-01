import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { DatabaseSync, backup } from "node:sqlite";
import { fixture } from "./support.mjs";
import { handle, bindForHTTP, stubLine } from "./line-fixture.mjs";
globalThis.fetch = stubLine;
import { post, pair, validate } from "../packages/accounting/src/index.ts";
import { login } from "../packages/identity/src/index.ts";
import { execute } from "../packages/workflows/src/index.ts";
import { upload } from "../packages/workflows/src/files.ts";
import { dispatch, deliver, collect } from "../apps/jobs/src/index.ts";
function api(t, path, cookie = "aa", opts = {}) {
  return handle(
    new Request("https://app.example/api/" + path, {
      ...opts,
      headers: {
        cookie: "__Host-session=" + cookie,
        "X-Workspace-Id": "north",
        origin: "https://app.example",
        ...opts.headers,
      },
    }),
    { FILES: t.bucket },
    t.db,
  );
}
const count = (t, table) => t.scalar("SELECT count(*) FROM " + table);
const status = (t, p) => t.scalar("SELECT status FROM purchases WHERE id=?", p);
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]).buffer;
function bucket(t) {
  const objects = new Map();
  t.bucket = {
    put: async (k, b) => objects.set(k, b),
    get: async (k) => (objects.has(k) ? { body: objects.get(k) } : null),
    delete: async (k) => objects.delete(k),
  };
  return objects;
}
test("T01,T15 未承認・停止・閲覧専用・期限切れ・他拠点のアクセス拒否", async () => {
  const t = await fixture();
  bindForHTTP(t);
  for (const cookie of ["cc", "dd"])
    assert.equal((await api(t, "transactions", cookie)).status, 403);
  assert.equal(
    (
      await api(t, "dashboard", "aa", {
        headers: { "X-Workspace-Id": "other" },
      })
    ).status,
    403,
  );
  await t.run("suspend", "bob", { expectedVersion: 1 });
  assert.equal((await api(t, "transactions", "bb")).status, 403);
  t.raw.exec("UPDATE sessions SET expires=1");
  assert.equal((await api(t, "dashboard")).status, 401);
});
test("認証 claims・HTTP境界・actor詐称無効・CSRF", async () => {
  const t = await fixture();
  bindForHTTP(t);
  const claims = {
    iss: "https://access.line.me",
    aud: "abc",
    sub: "verified",
    exp: Date.now() / 1000 + 60,
  };
  for (const invalid of [
    { aud: "bad" },
    { iss: "bad" },
    { exp: 1 },
    { sub: "" },
  ]) {
    await assert.rejects(
      login(t.db, "secret", "abc", async () =>
        Response.json({ ...claims, ...invalid }),
      ),
      /AUTHENTICATION/,
    );
  }
  await login(t.db, "token", "abc", async () => Response.json(claims));
  assert.equal(
    t.scalar("select count(*) from users where subject='verified'"),
    1,
  );
  const req = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": "k",
      origin: "https://elsewhere",
    },
    body: JSON.stringify({ actorId: "ann", expectedVersion: 1 }),
  };
  assert.equal((await api(t, "members/wait/approve", "bb", req)).status, 403);
  req.headers.origin = "https://app.example";
  assert.equal((await api(t, "members/wait/approve", "bb", req)).status, 403);
  assert.equal(count(t, "audit"), 0);
});
test("T02,T03,T04,T05 取消理由・承認前確定禁止・予約解放", async () => {
  const t = await fixture();
  bindForHTTP(t);
  await t.income();
  const p = await t.submit();
  await assert.rejects(
    t.run("complete", p, { ...t.complete, expectedVersion: 1 }),
    /INVALID_STATE/,
  );
  await t.vote(p);
  await assert.rejects(
    t.run("cancel", p, { reason: "OTHER", expectedVersion: 2 }),
    /INVALID_INPUT/,
  );
  await t.run("cancel", p, {
    reason: "OTHER",
    note: "使用予定変更",
    expectedVersion: 2,
  });
  assert.equal(status(t, p), "CANCELLED");
  assert.equal(t.scalar("select status from reservations"), "RELEASED");
  await assert.rejects(t.run("complete", p, t.complete), /INVALID_STATE/);
  assert.equal(count(t, "entries"), 1);
});
test("T06,T13 同一結果・異なるpayload・別キーの二重確定・停止後の再送", async () => {
  const t = await fixture();
  bindForHTTP(t);
  await t.income();
  const p = await t.submit();
  await t.vote(p);
  const complete = (body, key) => t.run("complete", p, body, "ann", key);
  const r = await complete(t.complete, "fixed");
  assert.deepEqual(
    await complete(
      Object.fromEntries(Object.entries(t.complete).reverse()),
      "fixed",
    ),
    r,
  );
  await assert.rejects(
    complete({ ...t.complete, actualAmount: 1 }, "fixed"),
    /IDEMPOTENCY_CONFLICT/,
  );
  await assert.rejects(complete(t.complete, "different"), /INVALID_STATE/);
  assert.equal(count(t, "entries"), 2);
  assert.equal(
    t.scalar("select balance from balances where account='cash'"),
    35000,
  );
  t.raw.exec("UPDATE members SET status='SUSPENDED' WHERE id='ann'");
  await assert.rejects(complete(t.complete, "fixed"), /PERMISSION/);
});
test("T08 立替時に費用・債務、精算時に債務・現金。未精算債務の留保を解放", async () => {
  const t = await fixture();
  bindForHTTP(t);
  t.raw.exec(
    `UPDATE workspaces SET policy=json_set(policy,'$.reserveMode','HOLD_ADVANCES','$.advance',json('{"liability":"pay","limit":90000,"settlers":["ann"]}'))`,
  );
  await t.income();
  const p = await t.submit();
  await t.vote(p);
  await t.run("complete", p, {
    ...t.complete,
    paymentMethod: "ADVANCE",
    paymentAccountId: "pay",
  });
  const dashboard = async () => (await (await api(t, "dashboard")).json())[0];
  assert.equal((await dashboard()).available, 35000);
  assert.equal((await dashboard()).book, 100000);
  const e = t.scalar("select e from advances");
  await t.run("settle", e, { occurredAt: t.complete.occurredAt });
  assert.equal((await dashboard()).available, 35000);
  assert.equal((await dashboard()).book, 35000);
  assert.equal(
    t.scalar("select balance from balances where account='expense'"),
    65000,
  );
  assert.equal(t.scalar("select balance from balances where account='pay'"), 0);
  await assert.rejects(
    t.run("settle", e, { occurredAt: t.complete.occurredAt }),
    /INVALID_STATE/,
  );
});
test("T09 二段階仕訳検証、確定後の変更拒否、越境勘定拒否", async () => {
  const t = await fixture();
  bindForHTTP(t);
  const a = await t.actor();
  for (const v of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => validate(pair("cash", "sales", v)));
  assert.throws(() =>
    validate([
      ...pair("a", "b", Number.MAX_SAFE_INTEGER),
      ...pair("a", "b", 1),
    ]),
  );
  const plan = post(
    a,
    "e",
    "TEST",
    "s",
    "date",
    "date",
    pair("cash", "sales", 10),
  );
  plan[2].args[5] = 9;
  await assert.rejects(t.db.commit(plan), /INVALID_INPUT/);
  assert.equal(count(t, "entries"), 0);
  t.raw.exec(
    "INSERT INTO accounts VALUES('south','foreign','foreign','FUND',1)",
  );
  await assert.rejects(
    t.db.commit(
      post(a, "e", "TEST", "s", "date", "date", pair("foreign", "sales", 10)),
    ),
    /FOREIGN KEY/,
  );
  await t.income();
  for (const sql of [
    "update lines set amount=9",
    "delete from entries",
    "update entries set status='OPEN'",
    "delete from lines",
    "delete from audit",
    "insert into lines select w,e,8,account,side,amount,currency from lines limit 1",
  ])
    assert.throws(() => t.raw.exec(sql), /INVALID_STATE/);
});
test("T10 配信障害・重複配信と会計commitの独立", async () => {
  const t = await fixture();
  bindForHTTP(t);
  t.raw.exec("INSERT INTO notification_links VALUES('north','ann','ann',1)");
  await t.income();
  await assert.rejects(
    dispatch(t.db, {
      send: async () => {
        throw Error("queue");
      },
    }),
  );
  assert.equal(t.scalar("select sent from outbox"), 0);
  const ids = [];
  await dispatch(t.db, { send: async (m) => ids.push(m.eventId) });
  await assert.rejects(
    deliver(
      t.db,
      ids[0],
      "token",
      async () => new Response(null, { status: 503 }),
      "line",
      "line",
    ),
  );
  let sends = 0;
  const send = async () => {
    sends++;
    return new Response(null, { status: 200 });
  };
  globalThis.fetch = async () => new Response(null, { status: 404 });
  try {
    await assert.rejects(deliver(t.db, ids[0], "token", send, "line", "line"));
    assert.equal(sends, 0);
  } finally {
    globalThis.fetch = stubLine;
  }
  await deliver(t.db, ids[0], "token", send, "line", "line");
  await deliver(t.db, ids[0], "token", send, "line", "line");
  assert.equal(sends, 1);
  assert.equal(
    t.scalar("select balance from balances where account='cash'"),
    100000,
  );
});
test("T11,T16,T17,T18 証憑境界、同一明細、孤立回収・自動照合の禁止", async () => {
  const t = await fixture();
  bindForHTTP(t);
  const objects = bucket(t),
    a = await t.actor();
  const { id } = await upload(t.db, t.bucket, a, "f", png, "r");
  assert.equal((await api(t, "evidence/" + id)).status, 200);
  assert.equal(
    (
      await api(t, "evidence/" + id, "aa", {
        headers: { "X-Workspace-Id": "south" },
      })
    ).status,
    403,
  );
  assert.equal((await api(t, "evidence/" + id, "bb")).status, 404);
  const b = {
    source: "csv",
    externalAccountId: "X",
    evidenceId: id,
    rows: [
      {
        currency: "JPY",
        externalId: "1",
        amount: 100,
        occurredAt: "2026-01-01T00:00:00Z",
        merchant: "A",
      },
    ],
  };
  await t.run("import", "", b);
  await assert.rejects(t.run("import", "", b), /UNIQUE|IDEMPOTENCY_CONFLICT/);
  assert.equal(count(t, "statement_items"), 1);
  assert.equal(count(t, "matches"), 0);
  assert.equal(count(t, "entries"), 0);
  await t.run("reconcile", "", {
    evidenceId: id,
    accountId: "cash",
    asOf: b.rows[0].occurredAt,
    actualBalance: 100,
    reason: "実査",
  });
  assert.equal(t.scalar("SELECT difference FROM reconciliation_runs"), 100);
  const failed = {
    ...t.bucket,
    put: async (k, b) => {
      objects.set(k, b);
      throw Error("connection lost");
    },
  };
  await assert.rejects(upload(t.db, failed, a, "other", png, "r"));
  t.raw.exec("UPDATE evidence SET created='2001-01-01' WHERE status='STAGING'");
  await collect(t.db, t.bucket);
  assert.equal(objects.size, 1);
});
test("T12 障害注入で状態・仕訳・予約・監査・outbox・冪等結果を全件ロールバック", async () => {
  const t = await fixture();
  bindForHTTP(t);
  await t.income();
  const p = await t.submit();
  await t.vote(p);
  const tables = ["entries", "lines", "audit", "outbox", "idempotency"];
  const before = tables.map((n) => count(t, n));
  t.raw.exec(
    "CREATE TRIGGER fault BEFORE INSERT ON idempotency BEGIN SELECT RAISE(ABORT,'injected fault'); END",
  );
  await assert.rejects(t.run("complete", p, t.complete), /injected/);
  assert.deepEqual(
    tables.map((n) => count(t, n)),
    before,
  );
  assert.equal(status(t, p), "APPROVED");
  assert.equal(t.scalar("SELECT status FROM reservations"), "ACTIVE");
});
for (const scenario of ["reserve", "cancel", "retry", "purchase-transfer"])
  test("T07/T14 concurrent " + scenario, async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), "account-test-")),
      file = join(dir, "db"),
      t = await fixture(file);
    ctx.after(() => {
      t.raw.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await t.income();
    const p = await t.submit();
    const barrier = new SharedArrayBuffer(4);
    const ann = await t.actor(),
      bob = await t.actor("bob");
    let commands;
    if (scenario === "purchase-transfer") {
      t.raw.exec("insert into accounts values('north','bank','bank','FUND',1)");
      await t.run("transfer-rule", "", {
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
      const transfer = await t.run("transfer-submit", "", {
        src: "cash",
        dst: "bank",
        amount: 60000,
        planned: "2026-01-02",
        purpose: "移動",
      });
      commands = [
        { op: "vote", target: p },
        { op: "transfer-vote", target: transfer.id },
      ].map((c) => ({
        ...c,
        actor: bob,
        body: { expectedVersion: 1, decision: "YES" },
      }));
    } else if (scenario === "reserve") {
      const other = await t.submit(50000);
      commands = [p, other].map((target) => ({
        op: "vote",
        target,
        actor: bob,
        body: { expectedVersion: 1, decision: "YES" },
      }));
    } else {
      await t.vote(p);
      const complete = {
        actor: ann,
        op: "complete",
        target: p,
        body: t.complete,
        key: "retry",
      };
      commands = [
        complete,
        scenario === "retry"
          ? complete
          : {
              actor: ann,
              op: "cancel",
              target: p,
              body: { expectedVersion: 2, reason: "INPUT_ERROR" },
            },
      ];
    }
    const results = await Promise.all(
      commands.map(
        (command) =>
          new Promise((resolve, reject) => {
            const worker = new Worker(new URL("./racer.mjs", import.meta.url), {
              workerData: {
                barrier,
                file,
                key: crypto.randomUUID(),
                ...command,
              },
            });
            worker.once("message", resolve);
            worker.once("error", reject);
          }),
      ),
    );
    if (scenario === "purchase-transfer") {
      assert.equal(t.scalar("select count(*) from fund_reservations"), 1);
      const reserved = t.scalar("select sum(amount) from fund_reservations");
      assert.ok(reserved === 60000 || reserved === 70000);
      assert.ok(
        results.every(
          (r) => r.result || r.error === "INSUFFICIENT_AVAILABLE_FUNDS",
        ),
      );
    } else if (scenario === "reserve") {
      assert.ok(
        results.every((r) => r.result),
        JSON.stringify(results),
      );
      assert.equal(count(t, "votes"), 2);
      assert.equal(
        t.scalar("SELECT count(*) FROM purchases WHERE status='APPROVED'"),
        1,
      );
      assert.ok(t.scalar("SELECT sum(amount) FROM reservations") <= 100000);
    } else if (scenario === "cancel") {
      assert.equal(results.filter((r) => r.result).length, 1);
      assert.match(results.find((r) => r.error).error, /VERSION_CONFLICT/);
    } else {
      assert.deepEqual(results[0].result, results[1].result);
      assert.equal(count(t, "entries"), 2);
    }
  });
test("T19 SQLiteバックアップを別DBに復元し残高とFKを照合", async (ctx) => {
  const t = await fixture();
  bindForHTTP(t);
  await t.income();
  const p = await t.submit();
  await t.vote(p);
  await t.run("complete", p, t.complete);
  const dir = mkdtempSync(join(tmpdir(), "restore-")),
    file = join(dir, "restored");
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  await backup(t.raw, file);
  const restored = new DatabaseSync(file);
  assert.deepEqual(
    restored.prepare("select * from balances order by account").all(),
    t.raw.prepare("select * from balances order by account").all(),
  );
  assert.deepEqual(restored.prepare("pragma foreign_key_check").all(), []);
  restored.close();
});
test("未設定方針・自己票・取消権限・超過額・証憑必須", async () => {
  const t = await fixture();
  bindForHTTP(t);
  t.raw.exec(
    "UPDATE workspaces SET policy=json_set(policy,'$.evidenceRequired',json('true'))",
  );
  await t.income();
  const p = await t.submit();
  await assert.rejects(
    t.run("vote", p, { expectedVersion: 1, decision: "YES" }),
    /PERMISSION/,
  );
  await t.vote(p);
  await assert.rejects(
    t.run("cancel", p, { expectedVersion: 2, reason: "INPUT_ERROR" }, "bob"),
    /PERMISSION/,
  );
  await assert.rejects(
    t.run("complete", p, { ...t.complete, actualAmount: 70001 }),
    /APPROVAL_REQUIRED/,
  );
  await assert.rejects(t.run("complete", p, t.complete), /EVIDENCE_REQUIRED/);
  t.raw.exec("UPDATE workspaces SET policy=NULL");
  await assert.rejects(t.submit(), /POLICY_UNCONFIGURED/);
});
test("生成した操作列で確定仕訳の貸借一致と業務キーの一意性を保つ", async () => {
  const t = await fixture();
  bindForHTTP(t);
  let seed = 7891;
  const next = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed;
  };
  await t.income(2000000);
  for (let i = 0; i < 45; i++) {
    const estimate = (next() % 10000) + 1,
      p = await t.submit(estimate);
    await t.vote(p);
    if (next() % 3 === 0)
      await t.run("cancel", p, { reason: "INPUT_ERROR", expectedVersion: 2 });
    else {
      const b = { ...t.complete, actualAmount: estimate };
      await t.run("complete", p, b, "ann", "retry");
      await t.run("complete", p, b, "ann", "retry");
    }
    assert.equal(
      t.scalar(
        "select count(*) from (select e from lines group by e having sum(case side when 'DEBIT' then amount else -amount end)<>0)",
      ),
      0,
    );
    assert.equal(
      t.scalar(
        "select count(*) from (select ref from entries group by source,ref,posting having count(*)>1)",
      ),
      0,
    );
  }
});
