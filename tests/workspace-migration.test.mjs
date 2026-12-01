import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, backup } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./support.mjs";
test("T09 v0.4全テーブルの保持・バックアップを別DBへ復元・0004再適用", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "v05-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(join(dir, "original.sqlite"), 4);
  t.after(() => f.raw.close());
  f.raw
    .exec(`INSERT INTO entries VALUES('north','e','INCOME','e','NORMAL','ann','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','OPEN',NULL);
 INSERT INTO lines VALUES('north','e',0,'cash','DEBIT',500,'JPY'),('north','e',1,'sales','CREDIT',500,'JPY');
 UPDATE entries SET status='POSTED' WHERE id='e';
 INSERT INTO audit VALUES('north','audit','ann','journal.posted','e',1,'{"category":"売上"}','request','2026-01-01');
 INSERT INTO purchases SELECT 'north','purchase','ann','部品',1,'店','整備',200,'APPROVED',2,policy,'2026-01-01',NULL,NULL FROM workspaces WHERE id='north';
 INSERT INTO eligible VALUES('north','purchase','bob'); INSERT INTO votes VALUES('north','purchase','bob','YES',NULL,'2026-01-01');
 INSERT INTO reservations VALUES('north','purchase','cash',200,'ACTIVE');
 INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('binding','group','north','ann',1);
 INSERT INTO line_group_policies VALUES('binding','["balance"]','["purchase.submitted"]');
 INSERT INTO outbox(id,w,event) VALUES('event','north','{"eventType":"purchase.submitted","aggregateId":"purchase"}');`);
  const tables = f.raw
    .prepare("select name from sqlite_master where type='table' order by name")
    .all()
    .map((x) => x.name);
  const snapshot = (db) =>
    Object.fromEntries(
      [...tables, "balances", "fund_reservations"].map((n) => [
        n,
        db.prepare('SELECT * FROM "' + n + '" ORDER BY 1,2').all(),
      ]),
    );
  const before = snapshot(f.raw);
  const file = join(dir, "backup.sqlite");
  await backup(f.raw, file);
  const restored = new DatabaseSync(file);
  t.after(() => restored.close());
  restored.exec("pragma foreign_keys=on");
  assert.deepEqual(snapshot(restored), before);
  for (const db of [f.raw, restored]) {
    db.exec(readFileSync("migrations/0004_workspaces.sql", "utf8"));
    assert.deepEqual(snapshot(db), before);
    assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
    assert.equal(
      db.prepare("select count(*) n from platform_admins").get().n,
      0,
    );
    assert.equal(
      db.prepare("select enabled from workspace_directory limit 1").get()
        .enabled,
      1,
    );
  }
});
