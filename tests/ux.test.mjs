import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support.mjs";
import { handle, bindForHTTP, stubLine } from "./line-fixture.mjs";
globalThis.fetch = stubLine;
import { incomeFields } from "../apps/web/src/income.ts";
import { instantJST } from "../apps/web/src/labels.ts";
test("INC ID選択なし・未設定・安全整数・別拠点/無効勘定では記帳しない", async () => {
  const f = await fixture();
  bindForHTTP(f);
  const get = (path) =>
    handle(
      new Request("https://app.test/api/" + path, {
        headers: { cookie: "__Host-session=aa", "X-Workspace-Id": "north" },
      }),
      {},
      f.db,
    );
  const accounts = await (await get("accounts")).json();
  assert.ok(incomeFields(accounts));
  assert.equal(incomeFields(accounts.filter((a) => a.kind !== "FUND")), null);
  assert.equal(incomeFields([]), null);
  assert.equal(instantJST("2026-12-01T00:01"), "2026-11-30T15:01:00.000Z");
  for (const amount of [0, -1, 0.5, 2 ** 53])
    await assert.rejects(f.income(amount));
  f.raw.exec("update accounts set active=0 where w='north' and id='cash'");
  assert.equal(incomeFields(await (await get("accounts")).json()), null);
  await assert.rejects(f.income(100));
  assert.equal(f.scalar("select count(*) from entries"), 0);
});
test("OPS 月境界の収益・費用、月次科目とCSVの同一期間", async () => {
  const f = await fixture();
  bindForHTTP(f);
  for (const [date, amount] of [
    ["2026-11-30T14:59:00Z", 110],
    ["2026-11-30T15:00:00Z", 220],
  ])
    await f.run("income", "", {
      description: "会費",
      category: "会費",
      amount,
      occurredAt: date,
      paymentAccountId: "cash",
      incomeAccountId: "sales",
    });
  const get = (path) =>
    handle(
      new Request("https://app.test/api/" + path, {
        headers: { cookie: "__Host-session=aa", "X-Workspace-Id": "north" },
      }),
      {},
      f.db,
    );
  for (const [month, amount] of [
    ["2026-11", 110],
    ["2026-12", 220],
  ]) {
    const [total] = await (await get("summary/monthly?month=" + month)).json();
    assert.equal(total.income, amount);
    assert.equal(total.month, month);
    const rows = await (await get("reports/monthly?month=" + month)).json();
    assert.equal(rows.find((x) => x.name === "sales").amount, amount);
    const csv = await (
      await get("exports/transactions.csv?month=" + month)
    ).text();
    assert.equal(csv.split("\r\n").length, 3);
    assert.ok(csv.includes('"' + amount + '"'));
  }
});
