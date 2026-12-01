import { stmt, guard, type Store } from "../../contracts/src/index.ts";
import {
  initialAccounts,
  operations,
  type VerifiedGroup,
} from "../../identity/src/index.ts";
import { requireThat, string, digest } from "../../shared-kernel/src/index.ts";
export async function groupHome(db: Store, c: VerifiedGroup, token: string) {
  const accounts = await db.all(
    stmt(
      "SELECT a.id binding,CASE WHEN m.status='ACTIVE' THEN a.w END w,CASE WHEN a.visible=1 OR m.status='ACTIVE' THEN a.account_name END name,CASE WHEN m.status='ACTIVE' THEN m.id END id,m.status,CASE WHEN m.status='ACTIVE' THEN CASE WHEN m.role='OWNER' THEN 'OWNER' ELSE 'MEMBER' END END role,CASE WHEN m.status='ACTIVE' THEN l.kind END kind,CASE WHEN m.status='ACTIVE' THEN l.phase END phase,l.phase IN ('DRAFT','ACTIVE') joinable,CASE WHEN m.status='ACTIVE' THEN (SELECT json_group_array(operation) FROM member_operations p WHERE p.w=m.w AND p.m=m.id) END grants FROM active_group_accounts_view a JOIN account_states l ON l.w=a.w LEFT JOIN members m ON m.w=a.w AND m.user=? WHERE a.g=? ORDER BY a.approved_at,a.id",
      c.user,
      c.g,
    ),
  );
  const summary = await fetch(
    "https://api.line.me/v2/bot/group/" + encodeURIComponent(c.g) + "/summary",
    { headers: { authorization: "Bearer " + token }, redirect: "manual" },
  )
    .then(async (r) =>
      r.ok
        ? ((await r.json()) as { groupId: string; groupName: string })
        : null,
    )
    .catch(() => null);
  return {
    name: summary?.groupId === c.g ? summary.groupName : "LINEグループ",
    accounts,
    operations,
  };
}
function day(value: unknown) {
  requireThat(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const d = new Date(value + "T00:00:00Z");
  requireThat(
    Number.isFinite(d.getTime()) && d.toISOString().startsWith(value),
  );
  return value;
}
export async function createAccount(
  db: Store,
  c: VerifiedGroup,
  b: Record<string, unknown>,
  key: string,
) {
  const name = string(b.name).trim(),
    kind = b.kind;
  requireThat(
    key &&
      key.length <= 128 &&
      name &&
      name.length <= 100 &&
      (kind === "PERIOD" || kind === "REGULAR"),
  );
  const start = kind === "PERIOD" ? day(b.start) : null,
    end = kind === "PERIOD" ? day(b.end) : null;
  requireThat(!start || !end || start <= end);
  const payload = await digest(
    JSON.stringify([c.g, c.entry, name, kind, start, end, b.publish === true]),
  );
  async function replay() {
    const result = await db.one<{ w: string; payload: string }>(
      stmt(
        "SELECT w,payload FROM service_creations WHERE user=? AND key=?",
        c.user,
        key,
      ),
    );
    if (result) requireThat(payload === result.payload, "IDEMPOTENCY_CONFLICT");
    return result && { workspace: result.w };
  }
  const prior = await replay();
  if (prior) return prior;
  const w = crypto.randomUUID(),
    m = crypto.randomUUID(),
    binding = crypto.randomUUID(),
    now = new Date().toISOString(),
    event = crypto.randomUUID();
  try {
    await db.commit([
      guard(
        "(SELECT count(*) FROM service_creations WHERE user=? AND created>unixepoch()-3600)<5 AND (SELECT count(*) FROM service_creations s JOIN active_group_accounts_view a ON a.w=s.w WHERE a.g=? AND s.created>unixepoch()-3600)<20",
        [c.user, c.g],
        "RATE_LIMITED",
      ),
      stmt("INSERT INTO workspaces VALUES(?,?,NULL)", w, name),
      stmt(
        "UPDATE account_lifecycle SET kind=?,start_day=?,end_day=?,state=? WHERE w=?",
        kind,
        start,
        end,
        start ? "DRAFT" : "ACTIVE",
        w,
      ),
      stmt(
        "INSERT INTO members VALUES(?,?,?,'OWNER','ACTIVE',1)",
        w,
        m,
        c.user,
      ),
      ...initialAccounts(w),
      stmt(
        "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,?,?,?,?)",
        binding,
        c.g,
        w,
        m,
        Date.now(),
      ),
      stmt(
        "INSERT INTO line_group_policies(binding,topics) VALUES(?,'[\"workspace.created\"]')",
        binding,
      ),
      stmt(
        "INSERT INTO onboarding_names VALUES(?,?)",
        binding,
        Number(b.publish === true),
      ),
      stmt(
        "INSERT INTO service_creations VALUES(?,?,?,?,unixepoch())",
        c.user,
        key,
        payload,
        w,
      ),
      stmt(
        "INSERT INTO audit VALUES(?,?,?,'workspace.created',?,1,'{}',?,?)",
        w,
        event,
        m,
        w,
        key,
        now,
      ),
      notice(w, event, "workspace.created", w, now),
    ]);
  } catch (e) {
    const r = await replay();
    if (r) return r;
    throw e;
  }
  return { workspace: w };
}
function notice(
  w: string,
  event: string,
  type: string,
  target: string,
  at: string,
) {
  return stmt(
    "INSERT INTO outbox(id,w,event) VALUES(?,?,json_object('eventId',?,'workspaceId',?,'schemaVersion',1,'eventType',?,'aggregateId',?,'aggregateVersion',1,'occurredAt',?,'correlationId',?,'payload',json('{}')))",
    event,
    w,
    event,
    w,
    type,
    target,
    at,
    event,
  );
}
export async function applyToAccount(
  db: Store,
  c: VerifiedGroup,
  binding: string,
) {
  const target = await db.one<{ w: string }>(
    stmt(
      "SELECT w FROM active_group_accounts_view WHERE g=? AND id=?",
      c.g,
      binding,
    ),
  );
  requireThat(target, "PERMISSION_DENIED");
  const w = target.w,
    m = crypto.randomUUID(),
    e = crypto.randomUUID(),
    now = new Date().toISOString();
  await db.commit([
    guard(
      "EXISTS(SELECT 1 FROM active_group_accounts_view a JOIN account_states l ON l.w=a.w WHERE a.id=? AND a.g=? AND l.phase IN ('ACTIVE','DRAFT'))",
      [binding, c.g],
      "PERMISSION_DENIED",
    ),
    stmt(
      "INSERT INTO members VALUES(?,?,?,'OPERATOR','PENDING',1) ON CONFLICT(w,user) DO NOTHING",
      w,
      m,
      c.user,
    ),
    stmt(
      "INSERT INTO audit SELECT ?,?,?,'member.joined',?,1,'{}',?,? WHERE changes()=1",
      w,
      e,
      m,
      m,
      e,
      now,
    ),
    stmt(
      "INSERT INTO outbox(id,w,event) SELECT ?,?,json_object('eventId',?,'workspaceId',?,'schemaVersion',1,'eventType','member.joined','aggregateId',?,'aggregateVersion',1,'occurredAt',?,'correlationId',?,'payload',json('{}')) WHERE changes()=1",
      e,
      w,
      e,
      w,
      m,
      now,
      e,
    ),
    guard(
      "EXISTS(SELECT 1 FROM members WHERE w=? AND user=? AND status IN('PENDING','ACTIVE'))",
      [w, c.user],
      "PERMISSION_DENIED",
    ),
  ]);
  return { requested: true };
}
export async function recoverChoices(db: Store, c: VerifiedGroup) {
  return db.all(
    stmt(
      "SELECT w.id,w.name FROM workspace_directory w JOIN members m ON m.w=w.id WHERE w.enabled=1 AND m.user=? AND m.role='OWNER' AND m.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM line_group_bindings b WHERE b.w=w.id) ORDER BY w.name",
      c.user,
    ),
  );
}
export async function recoverWorkspace(db: Store, c: VerifiedGroup, w: string) {
  const id = crypto.randomUUID();
  await db.commit([
    stmt(
      "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) SELECT ?,?,m.w,m.id,? FROM members m JOIN workspace_directory ws ON ws.id=m.w JOIN account_states l ON l.w=m.w WHERE m.w=? AND m.user=? AND m.status='ACTIVE' AND m.role='OWNER' AND ws.enabled=1 AND l.phase!='CLOSED' AND NOT EXISTS(SELECT 1 FROM line_group_bindings b WHERE b.w=m.w)",
      id,
      c.g,
      Date.now(),
      w,
      c.user,
    ),
    guard("changes()=1", [], "PERMISSION_DENIED"),
    stmt("INSERT INTO line_group_policies(binding) VALUES(?)", id),
    stmt(
      "INSERT INTO audit SELECT w,?,approved_by,'legacy.group-linked',id,1,'{}',?,? FROM line_group_bindings WHERE id=?",
      crypto.randomUUID(),
      crypto.randomUUID(),
      new Date().toISOString(),
      id,
    ),
  ]);
  return { workspace: w };
}
