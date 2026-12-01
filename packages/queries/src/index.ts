import { incomeLine, expenseLine } from "./profit.ts";
import {
  stmt,
  guard,
  type Store,
  type RequestContext,
  type SummaryKind,
  type QueryResult,
} from "../../contracts/src/index.ts";
import { requireThat } from "../../shared-kernel/src/index.ts";
export const dashboardSQL =
  "SELECT a.id,a.name,coalesce(b.balance,0) book,coalesce(r.reserved,0) reserved,coalesce(d.held,0) unsettled,coalesce(b.balance,0)-coalesce(r.reserved,0)-coalesce(d.held,0) available FROM accounts a LEFT JOIN balances b ON b.w=a.w AND b.account=a.id LEFT JOIN (SELECT w,account,sum(amount) reserved FROM fund_reservations GROUP BY w,account) r ON r.w=a.w AND r.account=a.id LEFT JOIN (SELECT w,fund,sum(amount) held FROM advances WHERE settled IS NULL GROUP BY w,fund) d ON d.w=a.w AND d.fund=a.id WHERE a.kind='FUND' AND a.active=1 AND a.w=?";
export async function summary(
  db: Store,
  c: RequestContext,
  kind: SummaryKind,
  month: string,
): Promise<QueryResult> {
  await db.commit([guard(c.gate.sql, c.gate.args, "PERMISSION_DENIED")]);
  const gate = " AND " + c.gate.sql,
    params = [c.workspace, ...c.gate.args];
  switch (kind) {
    case "balance": {
      const rows = await db.all<Record<string, number | string>>(
        stmt(dashboardSQL + gate + " ORDER BY a.id", ...params),
      );
      const total = rows
        .reduce((sum, row) => sum + BigInt(row.available), 0n)
        .toString();
      return rows.map((row) => ({ ...row, totalAvailable: total }));
    }
    case "monthly":
      requireThat(/^\d{4}-(0[1-9]|1[0-2])$/.test(month));
      return db.all(
        stmt(
          `SELECT totals.*,income-expense net FROM (SELECT strftime('%Y-%m',?) month,coalesce(sum(${incomeLine}),0) income,coalesce(sum(${expenseLine}),0) expense FROM entries e JOIN lines l ON l.w=e.w AND l.e=e.id JOIN accounts a ON a.w=l.w AND a.id=l.account WHERE e.w=? AND strftime('%Y-%m',e.occurred,'+9 hours')=? AND e.status='POSTED') totals WHERE ` +
            c.gate.sql,
          month + "-01",
          c.workspace,
          month,
          ...c.gate.args,
        ),
      );
    case "recent":
      return db.all(
        stmt(
          "SELECT date(e.occurred,'+9 hours') day,e.source,(SELECT src.name||' → '||dst.name FROM transfers t JOIN accounts src ON src.w=t.w AND src.id=t.src JOIN accounts dst ON dst.w=t.w AND dst.id=t.dst WHERE t.w=e.w AND t.id=e.ref AND e.source='TRANSFER') direction,sum(l.amount) amount FROM entries e JOIN lines l ON l.w=e.w AND l.e=e.id AND l.side='DEBIT' WHERE e.w=? AND e.status='POSTED'" +
            gate +
            " GROUP BY e.id ORDER BY e.occurred DESC,e.id DESC LIMIT 5",
          ...params,
        ),
      );
    case "pending":
      return db.all(
        stmt(
          "SELECT * FROM (SELECT (SELECT count(*) FROM transfers WHERE w=? AND status='PENDING') transfers,count(*) count,coalesce(sum(yes_count),0) yes,coalesce(sum(required_count),0) required FROM purchase_overview WHERE w=? AND status='PENDING') WHERE " +
            c.gate.sql,
          c.workspace,
          ...params,
        ),
      );
  }
}
export function jstMonth(date = new Date()) {
  return new Date(date.getTime() + 32400000).toISOString().slice(0, 7);
}
export { historyQuery } from "./history.ts";
