import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, backup } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "./support.mjs";
test("v0.6の帳簿・会員・監査・連携設定を保持し、移行前バックアップから復元できる", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "recover07-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await fixture(join(dir, "source.sqlite"), 6);
  await f.income();
  f.raw.exec(
    "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('original','group','north','ann',1); INSERT INTO line_group_policies(binding) VALUES('original')",
  );
  const tables = f.raw
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((x) => x.name);
  const snapshot = (db) =>
    Object.fromEntries(
      tables.map((name) => [
        name,
        db.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all(),
      ]),
    );
  const before = snapshot(f.raw);
  await backup(f.raw, join(dir, "backup.sqlite"));
  f.raw.exec(readFileSync("migrations/0006_user_accounts.sql", "utf8"));
  assert.deepEqual(snapshot(f.raw), before);
  assert.equal(
    f.scalar("SELECT phase FROM account_states WHERE w='north'"),
    "ACTIVE",
  );
  assert.equal(
    f.scalar(
      "SELECT count(*) FROM member_operations WHERE w='north' AND m='reader' AND operation='overview'",
    ),
    1,
  );
  assert.deepEqual(f.raw.prepare("PRAGMA foreign_key_check").all(), []);
  f.raw.close();
  const restored = new DatabaseSync(join(dir, "backup.sqlite"));
  assert.deepEqual(snapshot(restored), before);
  assert.equal(
    restored.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  restored.close();
});
