import { stmt, guard, type Actor } from "../../contracts/src/index.ts";
import { parseCSV } from "./csv.ts";
import {
  requireThat,
  string,
  yen,
  positive,
} from "../../shared-kernel/src/index.ts";
function proof(a: Actor, file: string) {
  return guard(
    "EXISTS(SELECT 1 FROM evidence WHERE w=? AND id=? AND actor=? AND status='FINAL')",
    [a.workspace, file, a.member],
    "EVIDENCE_REQUIRED",
  );
}
export function importRows(a: Actor, b: Record<string, unknown>) {
  const file = string(b.evidenceId),
    source = string(b.source),
    account = string(b.externalAccountId);
  const rows = typeof b.csv === "string" ? parseCSV(b.csv) : b.rows;
  requireThat(Array.isArray(rows) && rows.length > 0 && rows.length <= 30);
  return [
    proof(a, file),
    ...rows.flatMap((row) => {
      requireThat(row && typeof row === "object" && row.currency === "JPY");
      const date = string(row.occurredAt);
      requireThat(date.endsWith("Z") && Number.isFinite(Date.parse(date)));
      const ext = string(row.externalId);
      return [
        guard(
          "NOT EXISTS(SELECT 1 FROM statement_items WHERE w=? AND source=? AND account=? AND external_id=?)",
          [a.workspace, source, account, ext],
          "IDEMPOTENCY_CONFLICT",
        ),
        stmt(
          "INSERT INTO statement_items VALUES(?,?,?,?,?,?,?,?,?)",
          a.workspace,
          crypto.randomUUID(),
          source,
          account,
          string(row.externalId),
          yen(row.amount),
          new Date(date).toISOString(),
          string(row.merchant),
          file,
        ),
      ];
    }),
  ];
}
export function reconcile(
  a: Actor,
  id: string,
  b: Record<string, unknown>,
  asOf: string,
) {
  const file = string(b.evidenceId),
    account = string(b.accountId),
    actual = yen(b.actualBalance);
  const book =
    "coalesce((SELECT sum(CASE l.side WHEN 'DEBIT' THEN amount ELSE -amount END) FROM lines l JOIN entries e ON e.w=l.w AND e.id=l.e WHERE l.w=? AND l.account=? AND e.status='POSTED' AND e.occurred<=?),0)";
  return [
    proof(a, file),
    guard(
      "EXISTS(SELECT 1 FROM accounts WHERE w=? AND id=? AND kind='FUND')",
      [a.workspace, account],
      "INVALID_INPUT",
    ),
    stmt(
      "INSERT INTO reconciliation_runs SELECT ?,?,?,?,balance,?,?-balance,?,?,? FROM (SELECT " +
        book +
        " balance)",
      a.workspace,
      id,
      account,
      asOf,
      actual,
      actual,
      a.member,
      file,
      string(b.reason),
      a.workspace,
      account,
      asOf,
    ),
  ];
}
export function match(a: Actor, b: Record<string, unknown>, at: string) {
  const w = a.workspace,
    item = string(b.statementId),
    entry = string(b.entryId),
    amount = positive(b.matchedAmount),
    fund = string(b.fundAccountId);
  // Both allocation limits are checked in the same write batch. Account and sign link a payment to its journal leg.
  const movement =
    "(SELECT sum(CASE side WHEN 'DEBIT' THEN amount ELSE -amount END) FROM lines WHERE w=? AND e=? AND account=?)";
  return [
    guard(
      "NOT EXISTS(SELECT 1 FROM statement_items s JOIN evidence f ON f.w=s.w AND f.id=s.file JOIN evidence_links k ON k.w=s.w AND k.e=? JOIN evidence original ON original.w=k.w AND original.id=k.file WHERE s.w=? AND s.id=? AND f.sha=original.sha)",
      [entry, w, item],
      "INVALID_INPUT",
    ),
    guard(
      "EXISTS(SELECT 1 FROM accounts WHERE w=? AND id=? AND kind='FUND')",
      [w, fund],
      "INVALID_INPUT",
    ),
    guard(
      "EXISTS(SELECT 1 FROM statement_items s JOIN evidence f ON f.w=s.w AND f.id=s.file WHERE s.w=? AND s.id=? AND f.actor=? AND f.status='FINAL')",
      [w, item, a.member],
      "PERMISSION_DENIED",
    ),
    guard(
      "EXISTS(SELECT 1 FROM entries WHERE w=? AND id=? AND status='POSTED')",
      [w, entry],
      "INVALID_STATE_TRANSITION",
    ),
    guard(
      "NOT EXISTS(SELECT 1 FROM matches WHERE w=? AND item=? AND e=?)",
      [w, item, entry],
      "INVALID_STATE_TRANSITION",
    ),
    guard(
      "EXISTS(SELECT 1 FROM statement_items s WHERE w=? AND id=? AND sign(amount)=sign(" +
        movement +
        ") AND abs(amount)>=?+coalesce((SELECT sum(amount) FROM matches WHERE w=? AND item=?),0))",
      [w, item, w, entry, fund, amount, w, item],
      "INVALID_INPUT",
    ),
    guard(
      "abs(" +
        movement +
        ")>=?+coalesce((SELECT sum(m.amount) FROM matches m JOIN statement_items s ON s.w=m.w AND s.id=m.item WHERE m.w=? AND m.e=? AND sign(s.amount)=sign(" +
        movement +
        ")),0)",
      [w, entry, fund, amount, w, entry, w, entry, fund],
      "INVALID_INPUT",
    ),
    stmt(
      "INSERT INTO matches VALUES(?,?,?,?,?,?)",
      w,
      item,
      entry,
      amount,
      a.member,
      at,
    ),
    stmt(
      "INSERT INTO evidence_reviews SELECT s.w,s.file,coalesce((SELECT max(revision) FROM evidence_reviews WHERE w=s.w AND file=s.file),0)+1,CASE WHEN NOT EXISTS(SELECT 1 FROM statement_items i WHERE i.w=s.w AND i.file=s.file AND abs(i.amount)!=coalesce((SELECT sum(amount) FROM matches WHERE w=i.w AND item=i.id),0)) THEN 'MATCHED' ELSE 'REVIEWED' END,?,?,? FROM statement_items s WHERE s.w=? AND s.id=?",
      string(b.basis),
      a.member,
      at,
      w,
      item,
    ),
  ];
}
