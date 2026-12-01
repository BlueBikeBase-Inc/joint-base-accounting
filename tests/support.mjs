import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { execute } from "../packages/workflows/src/index.ts";
import { digest } from "../packages/shared-kernel/src/index.ts";
export function adapt(raw) {
  return {
    one: async (s) => raw.prepare(s.sql).get(...s.args) ?? null,
    all: async (s) => raw.prepare(s.sql).all(...s.args),
    commit: async (plan) => {
      raw.exec("BEGIN IMMEDIATE");
      try {
        for (const s of plan) raw.prepare(s.sql).run(...s.args);
        raw.exec("COMMIT");
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
export async function fixture(file = ":memory:", schemaVersion = 7) {
  const raw = new DatabaseSync(file);
  raw.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000",
  );
  raw.exec(
    readFileSync(new URL("../migrations/0001.sql", import.meta.url), "utf8"),
  );
  raw.exec(
    readFileSync(
      new URL("../migrations/0002_line_portal.sql", import.meta.url),
      "utf8",
    ),
  );
  raw.exec(
    readFileSync(
      new URL("../migrations/0003_transfers.sql", import.meta.url),
      "utf8",
    ),
  );
  if (schemaVersion >= 5)
    raw.exec(
      readFileSync(
        new URL("../migrations/0004_workspaces.sql", import.meta.url),
        "utf8",
      ),
    );
  if (schemaVersion >= 6)
    raw.exec(
      readFileSync(
        new URL("../migrations/0005_group_entry.sql", import.meta.url),
        "utf8",
      ),
    );
  const db = adapt(raw),
    policy = {
      version: 1,
      eligible: ["bob"],
      required: 1,
      self: false,
      cancel: ["ann"],
      complete: ["ann"],
      fund: "cash",
      expense: "expense",
      reserveMode: "DIRECT_ONLY",
      evidenceRequired: false,
      noVote: "RECORD_ONLY",
    };
  for (const w of ["north", "south"]) {
    raw
      .prepare("insert into workspaces values(?,?,?)")
      .run(w, w, JSON.stringify(policy));
    for (const [id, role, status] of [
      ["ann", "OWNER", "ACTIVE"],
      ["bob", "OPERATOR", "ACTIVE"],
      ["reader", "VIEWER", "ACTIVE"],
      ["wait", "OPERATOR", "PENDING"],
    ]) {
      raw.prepare("insert or ignore into users values(?,'line',?)").run(id, id);
      raw
        .prepare("insert into members values(?,?,?,?,?,1)")
        .run(w, id, id, role, status);
      raw
        .prepare(
          "insert or ignore into sessions values(?,?,unixepoch()+3600,NULL)",
        )
        .run(
          await digest(
            id === "ann"
              ? "aa"
              : id === "bob"
                ? "bb"
                : id === "reader"
                  ? "cc"
                  : "dd",
          ),
          id,
        );
    }
    for (const [id, kind] of Object.entries({
      cash: "FUND",
      expense: "EXPENSE",
      sales: "INCOME",
      pay: "PAYABLE",
    }))
      raw
        .prepare("insert into accounts values(?,?,?,?,1)")
        .run(w, id, id, kind);
  }
  if (schemaVersion >= 7)
    raw.exec(
      readFileSync(
        new URL("../migrations/0006_user_accounts.sql", import.meta.url),
        "utf8",
      ),
    );
  const actor = async (m = "ann", w = "north") => ({
    workspace: w,
    member: m,
    session: await digest(
      m === "ann" ? "aa" : m === "bob" ? "bb" : m === "reader" ? "cc" : "dd",
    ),
  });
  const run = async (op, id, b, m = "ann", key = crypto.randomUUID()) =>
    execute(db, await actor(m), op, id, b, key, "test");
  const income = (amount = 100000) =>
    run("income", "", {
      description: "会費",
      category: "会費",
      paymentAccountId: "cash",
      incomeAccountId: "sales",
      amount,
      occurredAt: "2026-01-01T00:00:00Z",
    });
  const submit = async (estimate = 70000) =>
    (
      await run("submit", "", {
        item: "資材",
        purpose: "整備",
        quantity: 1,
        store: "店舗",
        estimate,
      })
    ).id;
  const vote = (id) =>
    run("vote", id, { decision: "YES", expectedVersion: 1 }, "bob");
  const complete = {
    actualAmount: 65000,
    paymentAccountId: "cash",
    occurredAt: "2026-01-02T00:00:00Z",
    expectedVersion: 2,
    evidenceIds: [],
  };
  return {
    raw,
    db,
    actor,
    run,
    income,
    submit,
    vote,
    complete,
    scalar: (sql, ...args) => Object.values(raw.prepare(sql).get(...args))[0],
  };
}
