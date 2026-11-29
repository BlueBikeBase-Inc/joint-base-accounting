import { stmt, guard, type Actor } from "../../contracts/src/index.ts";
export const available =
  "coalesce((SELECT balance FROM balances WHERE w=? AND account=?),0)-coalesce((SELECT sum(amount) FROM reservations WHERE w=? AND account=? AND status='ACTIVE'),0)-coalesce((SELECT sum(amount) FROM advances WHERE w=? AND fund=? AND settled IS NULL),0)";
export function reserve(
  a: Actor,
  p: string,
  fund: string,
  amount: number,
  required: number,
) {
  const w = a.workspace;
  return stmt(
    "INSERT INTO reservations SELECT ?,?,?,?,'ACTIVE' WHERE (SELECT count(*) FROM votes WHERE w=? AND p=? AND decision='YES')>=? AND (" +
      available +
      ")>=?",
    w,
    p,
    fund,
    amount,
    w,
    p,
    required,
    w,
    fund,
    w,
    fund,
    w,
    fund,
    amount,
  );
}
export function release(
  a: Actor,
  id: string,
  consumed: boolean,
  required: boolean,
) {
  const plan = [
    stmt(
      "UPDATE reservations SET status=? WHERE w=? AND p=? AND status='ACTIVE'",
      consumed ? "CONSUMED" : "RELEASED",
      a.workspace,
      id,
    ),
  ];
  if (required) plan.push(guard("changes()=1", [], "INVALID_STATE_TRANSITION"));
  return plan;
}
export function newAdvance(
  a: Actor,
  entry: string,
  liability: string,
  fund: string,
  amount: number,
) {
  return stmt(
    "INSERT INTO advances VALUES(?,?,?,?,?,?,NULL)",
    a.workspace,
    entry,
    a.member,
    liability,
    fund,
    amount,
  );
}
export function markSettled(a: Actor, entry: string, settlement: string) {
  return stmt(
    "UPDATE advances SET settled=? WHERE w=? AND e=? AND settled IS NULL",
    settlement,
    a.workspace,
    entry,
  );
}
