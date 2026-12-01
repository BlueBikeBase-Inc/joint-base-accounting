import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
import { upload } from "../packages/workflows/src/index.ts";
import { webhook } from "../packages/identity/src/index.ts";
test("契約 エラーの形・UTCイベント・承認スナップショット", async () => {
  const t = await fixture();
  const res = await handle(new Request("https://app.test/api/me"), {}, t.db);
  assert.equal(res.status, 401);
  assert.deepEqual(Object.keys((await res.json()).error).sort(), [
    "code",
    "details",
    "message",
    "requestId",
  ]);
  const p = await t.submit(10);
  t.raw.exec("UPDATE workspaces SET policy=NULL");
  await t.income();
  await t.vote(p);
  const e = JSON.parse(
    t.scalar(
      "SELECT event FROM outbox WHERE json_extract(event,'$.eventType')='purchase.approved'",
    ),
  );
  for (const k of [
    "eventId",
    "eventType",
    "schemaVersion",
    "workspaceId",
    "aggregateId",
    "aggregateVersion",
    "occurredAt",
    "correlationId",
    "payload",
  ])
    assert.ok(k in e);
  assert.equal(e.aggregateId, p);
  assert.equal(e.aggregateVersion, 2);
});
test("人手による分割照合。OCR誤読は仕訳・照合を更新しない", async () => {
  const t = await fixture(),
    a = await t.actor();
  const { id } = await upload(
    t.db,
    { put: async () => {} },
    a,
    "f",
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]).buffer,
    "r",
  );
  await t.run("parse", id, {
    parser: "fixture",
    confidence: 0.99,
    fields: { amount: 999999 },
  });
  assert.equal(t.scalar("select count(*) from parsed_evidence"), 1);
  assert.equal(t.scalar("select count(*) from evidence_reviews"), 0);
  const e1 = await t.income(75),
    e2 = await t.income(25);
  await t.run("import", "", {
    evidenceId: id,
    source: "CSV",
    externalAccountId: "A",
    csv: 'externalId,occurredAt,amount,currency,merchant\r\n01,2026-01-01T01:00:00Z,100,JPY,"shop, A"',
  });
  const statementId = t.scalar("select id from statement_items");
  const b = {
    statementId,
    fundAccountId: "cash",
    basis: "原本・入金時刻を照合",
    entryId: e1.id,
    matchedAmount: 75,
  };
  await t.run("match", "", b);
  assert.equal(t.scalar("select status from evidence_reviews"), "REVIEWED");
  await assert.rejects(
    t.run("match", "", { ...b, entryId: e2.id, matchedAmount: 26 }),
    /INVALID_INPUT/,
  );
  await t.run("match", "", { ...b, entryId: e2.id, matchedAmount: 25 });
  assert.equal(
    t.scalar(
      "select status from evidence_reviews order by revision desc limit 1",
    ),
    "MATCHED",
  );
});
test("署名済みWebhookを重複排除、未確認仕訳なし", async () => {
  const t = await fixture(),
    bytes = new TextEncoder().encode('{"events":[{"webhookEventId":"abc"}]}'),
    secret = "test";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = Buffer.from(
    await crypto.subtle.sign("HMAC", key, bytes),
  ).toString("base64");
  await assert.rejects(
    webhook(t.db, new Uint8Array([...bytes, 32]), signature, secret),
    /PERMISSION/,
  );
  await webhook(t.db, bytes, signature, secret);
  await webhook(t.db, bytes, signature, secret);
  assert.equal(t.scalar("select count(*) from processed_events"), 1);
  assert.equal(t.scalar("select count(*) from entries"), 0);
});
test("収入の逆仕訳は権限・予約残高を確認し、一回だけ成立", async () => {
  const t = await fixture(),
    income = await t.income(100),
    p = await t.submit(80);
  await t.vote(p);
  const b = { occurredAt: "2026-01-02T00:00:00Z", reason: "誤登録" };
  await assert.rejects(t.run("reverse", income.id, b), /PERMISSION_DENIED/);
  t.raw.exec(
    "UPDATE workspaces SET policy=json_set(policy,'$.reversalMembers',json('[\"ann\"]'))",
  );
  await assert.rejects(
    t.run("reverse", income.id, b),
    /INSUFFICIENT_AVAILABLE_FUNDS/,
  );
  await t.run("cancel", p, { reason: "INPUT_ERROR", expectedVersion: 2 });
  const correction = await t.run("reverse", income.id, b);
  assert.notEqual(correction.id, income.id);
  assert.equal(
    t.scalar("select balance from balances where account='cash'"),
    0,
  );
  await assert.rejects(
    t.run("reverse", income.id, b),
    /INVALID_STATE_TRANSITION/,
  );
});
test("参加・オーナー承認・再送の結果を検証", async () => {
  const t = await fixture();
  t.raw.exec(
    "INSERT INTO workspaces VALUES('new','新拠点',NULL); INSERT INTO members VALUES('new','ann','ann','OWNER','ACTIVE',1)",
  );
  const post = (route, token, b, key) =>
    handle(
      new Request("https://app.test/api/" + route, {
        method: "POST",
        headers: {
          origin: "https://app.test",
          cookie: "__Host-session=" + token,
          "X-Workspace-Id": "new",
          "Idempotency-Key": key,
          "content-type": "application/json",
        },
        body: JSON.stringify(b),
      }),
      {},
      t.db,
    );
  const { code: invite } = await (
    await post("access-codes", "aa", { kind: "INVITE" }, "issue")
  ).json();
  const joined = await (
    await post("members/join", "bb", { invite }, "J")
  ).json();
  assert.equal(joined.status, "PENDING");
  const approved = await post(
    "members/" + joined.id + "/approve",
    "aa",
    { expectedVersion: 1, role: "OPERATOR" },
    "A",
  );
  assert.equal(approved.status, 200);
  assert.deepEqual(
    await (await post("members/join", "bb", { invite }, "J")).json(),
    joined,
  );
  assert.equal(t.scalar("SELECT count(*) FROM audit WHERE w='new'"), 3);
});
test("ルール変更はオーナーのみ、版競合を拒否し既存申請を保存", async () => {
  const t = await fixture();
  const p = await t.submit();
  const policy = JSON.parse(
    t.scalar("select policy from workspaces where id='north'"),
  );
  policy.version = 2;
  await assert.rejects(
    t.run("configure", "", { expectedVersion: 1, policy }, "bob"),
    /PERMISSION_DENIED/,
  );
  await t.run("configure", "", { expectedVersion: 1, policy });
  await assert.rejects(
    t.run("configure", "", { expectedVersion: 1, policy }),
    /VERSION_CONFLICT/,
  );
  assert.equal(
    JSON.parse(t.scalar("select policy from purchases where id=?", p)).version,
    1,
  );
});
