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
