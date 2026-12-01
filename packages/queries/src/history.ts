import { incomeLine, expenseLine } from "./profit.ts";
import {
  stmt,
  type Store,
  type RequestContext,
  type Bind,
} from "../../contracts/src/index.ts";
import { requireThat } from "../../shared-kernel/src/index.ts";
export function historyQuery(
  db: Store,
  c: RequestContext,
  params: URLSearchParams,
  counts: boolean,
  limit: number,
  offset: number,
) {
  const day = "date(e.occurred,'+9 hours')",
    month = params.get("month") ?? "",
    selected = params.get("day") ?? "";
  requireThat(
    counts ? /^\d{4}-(0[1-9]|1[012])$/.test(month) : validDay(selected),
  );
  const conditions = ["e.w=?", "e.status='POSTED'", c.gate.sql],
    args: Bind[] = [c.workspace, ...c.gate.args];
  // The ledger stores canonical UTC instants. Bound the indexed scan before grouping in JST.
  const start = counts ? month + "-01" : selected;
  conditions.push(
    "e.occurred>=strftime('%Y-%m-%dT%H:%M:%fZ',?,'-9 hours')",
    "e.occurred<strftime('%Y-%m-%dT%H:%M:%fZ',?,?,'-9 hours')",
  );
  args.push(start, start, counts ? "+1 month" : "+1 day");
  for (const [key, op] of [
    ["from", ">="],
    ["to", "<="],
  ]) {
    const value = params.get(key);
    if (value) {
      requireThat(validDay(value));
      conditions.push(day + op + "?");
      args.push(value);
    }
  }
  const focus = params.get("entry");
  if (!counts && focus) {
    conditions.push("e.id=?");
    args.push(focus);
  }
  const kind = params.get("kind"),
    account = params.get("account");
  if (kind) {
    conditions.push("e.source=?");
    args.push(kind);
  }
  if (account) {
    conditions.push(
      "EXISTS(SELECT 1 FROM lines f WHERE f.w=e.w AND f.e=e.id AND f.account=?)",
    );
    args.push(account);
  }
  const from = " FROM entries e WHERE " + conditions.join(" AND ");
  if (counts)
    return db.all(
      stmt(
        `WITH selected AS (SELECT e.* ${from}), per_entry AS (
          SELECT e.id,date(e.occurred,'+9 hours') day,
          sum(${incomeLine}) income,
          sum(${expenseLine}) expense,
          EXISTS(SELECT 1 FROM audit original JOIN entries src ON src.id=original.target AND src.w=original.w
            WHERE src.w=e.w AND src.id=coalesce(e.reversal,e.id) AND src.source='INCOME' AND original.action='journal.posted' AND json_extract(original.detail,'$.category')='売上') sale
          FROM selected e JOIN lines l ON l.w=e.w AND l.e=e.id JOIN accounts a ON a.w=l.w AND a.id=l.account GROUP BY e.w,e.id)
          SELECT day,count(*) count,sum(income) income,sum(expense) expense,sum(income-expense) net,sum(CASE WHEN sale THEN income ELSE 0 END) sales FROM per_entry GROUP BY day ORDER BY day`,
        ...args,
      ),
    );
  return db.all(
    stmt(
      "SELECT e.*, (SELECT sum(amount) FROM lines WHERE w=e.w AND e=e.id AND side='DEBIT') amount,coalesce((SELECT note||' ・ '||counterparty||CASE direction WHEN 'IN' THEN 'からの入金' ELSE 'への出金' END FROM settlement_movements m WHERE m.w=e.w AND m.e=e.id),(SELECT item FROM purchases WHERE w=e.w AND id=e.ref AND e.source='PURCHASE'),(SELECT purpose FROM transfers WHERE w=e.w AND id=e.ref AND e.source='TRANSFER'),(SELECT json_extract(detail,'$.description') FROM audit WHERE w=e.w AND target=e.id AND action='journal.posted' LIMIT 1),'') description, (SELECT group_concat(name,' → ') FROM (SELECT a.name FROM lines l JOIN accounts a ON a.w=l.w AND a.id=l.account WHERE l.w=e.w AND l.e=e.id ORDER BY l.side)) accounts,e.source IN ('INCOME','TRANSFER') AND NOT EXISTS(SELECT 1 FROM entries x WHERE x.w=e.w AND x.reversal=e.id) AND EXISTS(SELECT 1 FROM workspaces ws,json_each(ws.policy,'$.reversalMembers') m WHERE ws.id=e.w AND m.value=?) canReverse,(SELECT group_concat(f.id) FROM evidence_links k JOIN evidence f ON f.w=k.w AND f.id=k.file WHERE k.w=e.w AND k.e=e.id AND f.actor=? AND f.status='FINAL') files,(SELECT id FROM entries x WHERE x.w=e.w AND x.reversal=e.id) correction" +
        from +
        " ORDER BY e.occurred DESC,e.id DESC LIMIT ? OFFSET ?",
      c.member,
      c.member,
      ...args,
      limit,
      offset,
    ),
  );
}
function validDay(value: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
