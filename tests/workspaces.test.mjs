import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support.mjs";
import { handle, bindForHTTP, stubLine } from "./line-fixture.mjs";
globalThis.fetch = stubLine;
import { linkAction } from "../packages/group-admin/src/index.ts";
import { portal } from "../packages/portal/src/index.ts";
import { groupNotifications } from "../packages/notification/src/index.ts";
import { deliver } from "../apps/jobs/src/index.ts";
import { upload } from "../packages/workflows/src/index.ts";
async function setup() {
  const f = await fixture();
  bindForHTTP(f);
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
  return { ...f, api, p: portal(f.db) };
}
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
