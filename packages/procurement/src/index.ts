import {
  stmt,
  guard,
  type Actor,
  type Store,
} from "../../contracts/src/index.ts";
import {
  positive,
  requireThat,
  string,
} from "../../shared-kernel/src/index.ts";
export interface Policy {
  version: number;
  eligible: string[];
  required: number;
  self: boolean;
  cancel: string[];
  complete: string[];
  fund: string;
  expense: string;
  reserveMode: "DIRECT_ONLY" | "HOLD_ADVANCES";
  advance?: { liability: string; limit: number; settlers: string[] };
  evidenceRequired: boolean;
  noVote: "RECORD_ONLY";
}
export function policy(raw: string | null): Policy {
  requireThat(raw, "POLICY_UNCONFIGURED");
  const p = JSON.parse(raw) as Policy;
  const supported = new Set([
    "version",
    "eligible",
    "required",
    "self",
    "cancel",
    "complete",
    "fund",
    "expense",
    "reserveMode",
    "advance",
    "evidenceRequired",
    "noVote",
    "openingMembers",
    "reversalMembers",
  ]);
  requireThat(
    p &&
      typeof p === "object" &&
      Object.keys(p).every((key) => supported.has(key)),
    "POLICY_UNCONFIGURED",
  );
  const ids = (v: unknown) =>
    Array.isArray(v) &&
    v.every((x) => typeof x === "string" && x.length > 0) &&
    new Set(v).size === v.length;
  requireThat(
    p &&
      ids(p.eligible) &&
      ids(p.cancel) &&
      ids(p.complete) &&
      Number.isSafeInteger(p.required) &&
      p.required > 0 &&
      p.required <= p.eligible.length &&
      typeof p.self === "boolean" &&
      typeof p.evidenceRequired === "boolean" &&
      (p.reserveMode === "DIRECT_ONLY" ||
        (p.reserveMode === "HOLD_ADVANCES" &&
          p.advance &&
          ids(p.advance.settlers) &&
          Number.isSafeInteger(p.advance.limit) &&
          p.advance.limit > 0 &&
          typeof p.advance.liability === "string")) &&
      p.noVote === "RECORD_ONLY" &&
      typeof p.fund === "string" &&
      typeof p.expense === "string" &&
      Number.isSafeInteger(p.version),
    "POLICY_UNCONFIGURED",
  );
  return p;
}
export interface Purchase {
  id: string;
  policy: string;
  estimate: number;
  version: number;
  status: string;
  requester: string;
}
export async function get(db: Store, a: Actor, id: string) {
  const row = await db.one<Purchase>(
    stmt("SELECT * FROM purchases WHERE w=? AND id=?", a.workspace, id),
  );
  requireThat(row, "RESOURCE_NOT_FOUND");
  return row;
}
export function submit(
  a: Actor,
  id: string,
  b: Record<string, unknown>,
  raw: string,
  p: Policy,
  at: string,
) {
  const members = p.eligible.filter((m) => p.self || m !== a.member);
  requireThat(members.length >= p.required, "POLICY_UNCONFIGURED");
  return [
    guard(
      "EXISTS(SELECT 1 FROM workspaces WHERE id=? AND policy=?)",
      [a.workspace, raw],
      "VERSION_CONFLICT",
    ),
    stmt(
      "INSERT INTO purchases VALUES(?,?,?,?,?,?,?,?, 'PENDING',1,?,?,NULL,NULL)",
      a.workspace,
      id,
      a.member,
      string(b.item),
      positive(b.quantity),
      string(b.store),
      string(b.purpose),
      positive(b.estimate),
      raw,
      at,
    ),
    ...members.flatMap((m) => [
      guard(
        "EXISTS(SELECT 1 FROM members WHERE w=? AND id=? AND status='ACTIVE' AND role IN ('OWNER','OPERATOR'))",
        [a.workspace, m],
        "POLICY_UNCONFIGURED",
      ),
      stmt("INSERT INTO eligible VALUES(?,?,?)", a.workspace, id, m),
    ]),
  ];
}
export function state(
  a: Actor,
  p: Purchase,
  version: unknown,
  states: string[],
) {
  requireThat(states.includes(p.status), "INVALID_STATE_TRANSITION");
  requireThat(positive(version) === p.version, "VERSION_CONFLICT");
  return guard(
    "EXISTS(SELECT 1 FROM purchases WHERE w=? AND id=? AND version=? AND status=?)",
    [a.workspace, p.id, p.version, p.status],
    "VERSION_CONFLICT",
  );
}
export function vote(
  a: Actor,
  id: string,
  b: Record<string, unknown>,
  at: string,
) {
  requireThat(b.decision === "YES" || b.decision === "NO");
  return [
    guard(
      "EXISTS(SELECT 1 FROM eligible WHERE w=? AND p=? AND m=?)",
      [a.workspace, id, a.member],
      "PERMISSION_DENIED",
    ),
    guard(
      "NOT EXISTS(SELECT 1 FROM votes WHERE w=? AND p=? AND m=?)",
      [a.workspace, id, a.member],
      "INVALID_STATE_TRANSITION",
    ),
    stmt(
      "INSERT INTO votes VALUES(?,?,?,?,?,?)",
      a.workspace,
      id,
      a.member,
      b.decision,
      b.comment == null ? null : string(b.comment),
      at,
    ),
  ];
}
export function afterVote(a: Actor, id: string) {
  return stmt(
    "UPDATE purchases SET version=version+1,status=CASE WHEN EXISTS(SELECT 1 FROM reservations WHERE w=? AND p=? AND status='ACTIVE') THEN 'APPROVED' ELSE 'PENDING' END WHERE w=? AND id=?",
    a.workspace,
    id,
    a.workspace,
    id,
  );
}
export function cancel(a: Actor, id: string, b: Record<string, unknown>) {
  const reason = string(b.reason);
  requireThat(
    [
      "OUT_OF_STOCK",
      "PRICE_CHANGED",
      "NO_LONGER_NEEDED",
      "ALTERNATIVE_SELECTED",
      "INPUT_ERROR",
      "OTHER",
    ].includes(reason),
  );
  const note = b.note == null ? null : string(b.note);
  requireThat(reason !== "OTHER" || note);
  return stmt(
    "UPDATE purchases SET status='CANCELLED',reason=?,note=?,version=version+1 WHERE w=? AND id=?",
    reason,
    note,
    a.workspace,
    id,
  );
}
export function complete(a: Actor, id: string) {
  return stmt(
    "UPDATE purchases SET status='PURCHASED',version=version+1 WHERE w=? AND id=?",
    a.workspace,
    id,
  );
}
export function exception(
  a: Actor,
  id: string,
  p: string,
  amount: number,
  at: string,
  reason: string,
) {
  return stmt(
    "INSERT INTO exceptions VALUES(?,?,?,?,?,?,?,'UNREVIEWED')",
    a.workspace,
    p,
    id,
    a.member,
    amount,
    at,
    reason,
  );
}
export function configure(a: Actor, input: unknown, expected: unknown) {
  requireThat(
    typeof expected === "number" &&
      Number.isSafeInteger(expected) &&
      expected >= 0,
  );
  const raw = JSON.stringify(input);
  const p = policy(raw);
  requireThat(p.version === expected + 1, "VERSION_CONFLICT");
  for (const key of ["openingMembers", "reversalMembers"]) {
    const ids = (input as Record<string, unknown>)[key];
    requireThat(
      ids === undefined ||
        (Array.isArray(ids) &&
          ids.every((id) => typeof id === "string" && id.length > 0)),
    );
  }
  return [
    stmt(
      "UPDATE workspaces SET policy=? WHERE id=? AND coalesce(json_extract(policy,'$.version'),0)=?",
      raw,
      a.workspace,
      expected,
    ),
    guard("changes()=1", [], "VERSION_CONFLICT"),
  ];
}
