import { stmt, guard, type Actor } from "../../contracts/src/index.ts";
import { validate, type Line } from "./domain/journal.ts";
export { validate, pair, type Line } from "./domain/journal.ts";
export function account(a: Actor, id: string, kind: string) {
  return guard(
    "EXISTS(SELECT 1 FROM accounts WHERE w=? AND id=? AND kind=? AND active=1)",
    [a.workspace, id, kind],
    "INVALID_INPUT",
  );
}
export function post(
  a: Actor,
  id: string,
  source: string,
  ref: string,
  occurred: string,
  at: string,
  lines: Line[],
  reversal: string | null = null,
) {
  validate(lines);
  return [
    stmt(
      "INSERT INTO entries VALUES(?,?,?,?,?,?,?,?, 'OPEN',?)",
      a.workspace,
      id,
      source,
      ref,
      "NORMAL",
      a.member,
      occurred,
      at,
      reversal,
    ),
    ...lines.map((l, i) =>
      stmt(
        "INSERT INTO lines VALUES(?,?,?,?,?,?,'JPY')",
        a.workspace,
        id,
        i,
        l.account,
        l.side,
        l.amount,
      ),
    ),
    stmt(
      "UPDATE entries SET status='POSTED' WHERE w=? AND id=?",
      a.workspace,
      id,
    ),
  ];
}
