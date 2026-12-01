import {
  stmt,
  guard,
  type Store,
  type Actor,
} from "../../contracts/src/index.ts";
import { requireThat } from "../../shared-kernel/src/index.ts";
const counts =
  "SELECT (SELECT count(*) FROM purchases WHERE w=w0 AND status IN('DRAFT','PENDING','APPROVED')) purchases,(SELECT count(*) FROM transfers WHERE w=w0 AND status IN('PENDING','APPROVED')) transfers,(SELECT count(*) FROM advances WHERE w=w0 AND settled IS NULL) advances,(SELECT count(*) FROM fund_reservations WHERE w=w0 AND amount<>0) reservations,(SELECT count(*) FROM accounts a JOIN balances b ON b.w=a.w AND b.account=a.id WHERE a.w=w0 AND a.kind IN('FUND','PAYABLE') AND b.balance<>0) balances,(SELECT count(*) FROM interaccount WHERE (src=w0 OR dst=w0) AND status='PENDING') exchanges FROM (SELECT ? w0)";
export async function lifecycle(
  db: Store,
  a: Actor,
  b: Record<string, unknown> | null,
) {
  const state = await db.one(
    stmt("SELECT * FROM account_states WHERE w=?", a.workspace),
  );
  const blockers = await db.one<Record<string, number>>(
    stmt(counts, a.workspace),
  );
  requireThat(state && blockers, "PERMISSION_DENIED");
  if (!b) return { ...state, blockers };
  requireThat(b.state === "CLOSED" || b.state === "SETTLING");
  const close = b.state === "CLOSED";
  await db.commit([
    guard(
      "EXISTS(SELECT 1 FROM account_states WHERE w=? AND version=? AND " +
        (close ? "phase='SETTLING'" : "phase IN('ACTIVE','DRAFT')") +
        ")",
      [a.workspace, Number(b.version)],
      "VERSION_CONFLICT",
    ),
    ...(close
      ? [
          guard(
            "EXISTS(SELECT 1 FROM (" +
              counts +
              ") WHERE purchases+transfers+advances+reservations+balances+exchanges=0)",
            [a.workspace],
            "INVALID_STATE_TRANSITION",
          ),
        ]
      : []),
    stmt(
      "UPDATE account_lifecycle SET state=?,version=version+1 WHERE w=?",
      b.state,
      a.workspace,
    ),
    stmt(
      "INSERT INTO audit VALUES(?,?,?,'account.lifecycle',?,?,?, ?,?)",
      a.workspace,
      crypto.randomUUID(),
      a.member,
      a.workspace,
      Number(b.version) + 1,
      JSON.stringify({ state: b.state }),
      crypto.randomUUID(),
      new Date().toISOString(),
    ),
  ]);
  return { state: b.state };
}
