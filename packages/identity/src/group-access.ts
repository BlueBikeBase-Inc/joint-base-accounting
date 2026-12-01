import {
  guard,
  stmt,
  type Store,
  type Bind,
  type Statement,
} from "../../contracts/src/index.ts";
import { requireThat } from "../../shared-kernel/src/index.ts";
export const operations = {
  overview: "残高・収支・最近の取引",
  history: "詳しい取引履歴",
  accounts: "勘定一覧",
  requests: "購入申請の閲覧",
  transfers: "資金移動の閲覧",
  advances: "立替残高",
  reports: "月次帳簿・CSV",
  documents: "証憑・決済明細の閲覧",
  submit: "購入申請",
  vote: "購入への投票",
  complete: "購入確定",
  cancel: "購入取消",
  exception: "例外報告",
  income: "収入登録",
  opening: "開始仕訳",
  reverse: "仕訳訂正",
  settle: "立替精算",
  "transfer-submit": "資金移動申請",
  "transfer-vote": "移動への投票",
  "transfer-execute": "移動の実行",
  "transfer-cancel": "移動取消",
  upload: "証憑登録",
  parse: "証憑解析",
  import: "明細取り込み",
  match: "明細照合",
  reconcile: "残高照合",
};
export type Gate = { sql: string; args: Bind[] };
export type VerifiedGroup = {
  g: string;
  entry: string;
  name: string;
  user: string;
  session: string;
  since: number;
  subject: string;
  checked: number;
};
export async function verifyGroup(
  db: Store,
  u: { id: string; hash: string },
  entry: string | null,
  env: {
    LINE_CHANNEL_ID: string;
    LINE_SAME_PROVIDER_LOGIN_CHANNEL?: string;
    LINE_ACCESS_TOKEN: string;
  },
): Promise<VerifiedGroup> {
  requireThat(
    entry &&
      env.LINE_CHANNEL_ID &&
      env.LINE_CHANNEL_ID === env.LINE_SAME_PROVIDER_LOGIN_CHANNEL &&
      env.LINE_ACCESS_TOKEN,
    "PERMISSION_DENIED",
  );
  const rec = await db.one<{ g: string; since: number; subject: string }>(
    stmt(
      "SELECT e.g,e.since,u.subject FROM group_entries e JOIN users u ON u.id=? AND u.provider=? WHERE e.entry=? AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=e.g AND d.last_leave>=e.since)",
      u.id,
      env.LINE_CHANNEL_ID,
      entry,
    ),
  );
  requireThat(rec, "PERMISSION_DENIED");
  const checked = Date.now();
  await assertLineMember(rec.g, rec.subject, env.LINE_ACCESS_TOKEN);
  return {
    ...rec,
    checked,
    entry,
    user: u.id,
    session: u.hash,
    name: "LINEグループ",
  };
}
export async function assertLineMember(
  g: string,
  subject: string,
  token: string,
) {
  const base = "https://api.line.me/v2/bot/group/" + encodeURIComponent(g);
  const options = {
    headers: { authorization: "Bearer " + token },
    redirect: "error" as const,
  };
  const profile = await fetch(
    base + "/member/" + encodeURIComponent(subject),
    options,
  )
    .then(async (r) =>
      r.ok ? ((await r.json()) as { userId?: string }) : null,
    )
    .catch(() => null);
  requireThat(profile?.userId === subject, "PERMISSION_DENIED");
}
export function groupGate(c: VerifiedGroup): Gate {
  return {
    sql: "EXISTS(SELECT 1 FROM group_entries e JOIN sessions s ON s.hash=? AND s.user=? AND s.revoked IS NULL AND s.expires>unixepoch() WHERE e.g=? AND e.entry=? AND unixepoch()*1000<?+30000 AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=e.g AND d.last_leave>=e.since) AND NOT EXISTS(SELECT 1 FROM member_departures d WHERE d.g=e.g AND d.subject=? AND d.at>=?))",
    args: [c.session, c.user, c.g, c.entry, c.checked, c.subject, c.checked],
  };
}
export function within(db: Store, gate: Gate): Store {
  const read = (s: Statement) =>
    stmt(
      "SELECT * FROM (" + s.sql + ") WHERE " + gate.sql,
      ...s.args,
      ...gate.args,
    );
  return {
    one: (s) => db.one(read(s)),
    all: (s) => db.all(read(s)),
    commit: (plan) =>
      db.commit([guard(gate.sql, gate.args, "PERMISSION_DENIED"), ...plan]),
  };
}
export function workspaceGate(
  c: VerifiedGroup,
  w: string,
  operation: string,
  write: boolean,
): Gate {
  const g = groupGate(c);
  const prepare = [
      "members",
      "configure",
      "transfer-rule",
      "group-policy",
      "lifecycle",
    ],
    finishing = [
      "complete",
      "cancel",
      "settle",
      "reverse",
      "transfer-execute",
      "transfer-cancel",
      "lifecycle",
      "settlement",
      "upload",
      "reconcile",
      "match",
      "exception",
    ];
  const states = write
    ? " AND (l.phase='ACTIVE' OR (l.phase='DRAFT' AND ?=1) OR (l.phase='SETTLING' AND ?=1))"
    : "";
  return {
    sql:
      g.sql +
      " AND EXISTS(SELECT 1 FROM active_group_accounts_view b JOIN account_states l ON l.w=b.w JOIN members m ON m.w=b.w WHERE b.g=? AND b.w=? AND m.user=? AND m.status='ACTIVE' AND (m.role='OWNER' OR EXISTS(SELECT 1 FROM member_operations p WHERE p.w=m.w AND p.m=m.id AND p.operation=?))" +
      states +
      ")",
    args: [
      ...g.args,
      c.g,
      w,
      c.user,
      operation,
      ...(write
        ? [
            Number(prepare.includes(operation)),
            Number(finishing.includes(operation)),
          ]
        : []),
    ],
  };
}
export function commandPermission(route: string) {
  const exact: Record<string, string> = {
    policy: "configure",
    incomes: "income",
    openings: "opening",
    purchases: "submit",
    transfers: "transfer-submit",
    "transfer-rules": "transfer-rule",
    evidence: "upload",
    imports: "import",
    matches: "match",
    reconciliations: "reconcile",
    lifecycle: "lifecycle",
    settlements: "settlement",
  };
  if (Object.hasOwn(exact, route)) return exact[route];
  const [resource, id, action, ...extra] = route.split("/");
  if (!id || !action || extra.length) return null;
  const permitted: Record<string, string[]> = {
    transfers: ["vote", "cancel", "execute"],
    purchases: ["vote", "complete", "cancel", "exception"],
    evidence: ["parse"],
    transactions: ["reverse", "settle"],
    members: ["approve", "role", "reject", "suspend", "leave"],
    "line-groups": ["group-policy"],
    settlements: ["accept", "cancel", "reverse"],
  };
  if (!permitted[resource]?.includes(action)) return null;
  return resource === "transfers"
    ? "transfer-" + action
    : resource === "members"
      ? "members"
      : resource === "settlements"
        ? "settlement"
        : action;
}
export function readPermission(route: string) {
  if (route === "income/accounts") return "income";
  if (
    /^(dashboard|summary\/(balance|recent|monthly|pending)|viewer\/(balance|recent|monthly))$/.test(
      route,
    )
  )
    return route.endsWith("/pending") ? "requests" : "overview";
  if (/^(history\/(calendar|day|accounts)|transactions)$/.test(route))
    return "history";
  if (/^(purchases|transfers)(\/[^/]+)?$/.test(route))
    return route.startsWith("purchases") ? "requests" : "transfers";
  if (/^(evidence(\/[^/]+)?|statements)$/.test(route)) return "documents";
  if (
    [
      "reports/monthly",
      "reports/totals",
      "reports/movements",
      "exports/transactions.csv",
    ].includes(route)
  )
    return "reports";
  if (
    [
      "accounts",
      "advances",
      "members",
      "policy",
      "transfer-rules",
      "line-groups",
      "audit-logs",
      "lifecycle",
      "settlements",
    ].includes(route)
  )
    return route;
  return null;
}
