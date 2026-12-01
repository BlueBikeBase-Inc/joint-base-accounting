import { stmt, guard, type Store } from "../../contracts/src/index.ts";
import { digest, string, requireThat } from "../../shared-kernel/src/index.ts";
type User = { id: string; hash: string };
const admin =
  "EXISTS(SELECT 1 FROM platform_admins p JOIN sessions s ON s.user=p.user WHERE p.user=? AND s.hash=? AND s.expires>unixepoch() AND s.revoked IS NULL)";
export async function isAdmin(db: Store, u: User) {
  return !!(await db.one(stmt("SELECT 1 WHERE " + admin, u.id, u.hash)));
}
export async function platform(
  db: Store,
  u: User,
  route: string,
  b: Record<string, unknown> | null,
  key: string,
) {
  const auth = guard(admin, [u.id, u.hash], "PERMISSION_DENIED");
  await db.commit([auth]);
  if (!b) {
    requireThat(route === "platform/workspaces", "RESOURCE_NOT_FOUND");
    return db.all(
      stmt(
        "SELECT * FROM workspace_directory WHERE " +
          admin +
          " ORDER BY name,id",
        u.id,
        u.hash,
      ),
    );
  }
  requireThat(key.length > 0 && key.length <= 128);
  const hash = await digest(
    JSON.stringify([route, b.name, b.mode, b.enabled, b.expectedVersion]),
  );
  const replay = async () => {
    const row = await db.one<{ w: string; version: number; hash: string }>(
      stmt(
        "SELECT * FROM platform_requests WHERE actor=? AND key=? AND " + admin,
        u.id,
        key,
        u.id,
        u.hash,
      ),
    );
    if (row) requireThat(row.hash === hash, "IDEMPOTENCY_CONFLICT");
    return row && { id: row.w, version: row.version };
  };
  const prior = await replay();
  if (prior) return prior;
  const create = route === "platform/workspaces",
    id = create ? crypto.randomUUID() : route.split("/")[2],
    plan = [auth],
    at = new Date().toISOString();
  let version = 1;
  if (create) {
    const member = crypto.randomUUID(),
      name = string(b.name).trim();
    requireThat(
      name.length > 0 &&
        name.length <= 100 &&
        (b.mode === "TRIAL" || b.mode === "LIVE"),
    );
    plan.push(
      guard(
        "(SELECT count(*) FROM platform_requests WHERE actor=? AND action='create' AND unixepoch(at)>unixepoch()-3600)<10",
        [u.id],
        "RATE_LIMITED",
      ),
      stmt("INSERT INTO workspaces VALUES(?,?,NULL)", id, name),
      stmt("INSERT INTO workspace_settings VALUES(?,?,1,1,?)", id, b.mode, at),
      stmt(
        "INSERT INTO members VALUES(?,?,?,'OWNER','ACTIVE',1)",
        id,
        member,
        u.id,
      ),
    );
    plan.push(
      stmt(
        "INSERT INTO audit VALUES(?,?,?,'workspace.created',?,1,'{}',?,?)",
        id,
        crypto.randomUUID(),
        member,
        id,
        crypto.randomUUID(),
        at,
      ),
    );
    plan.push(...initialAccounts(id));
  } else {
    requireThat(
      /^platform\/workspaces\/[^/]+\/status$/.test(route) &&
        typeof b.enabled === "boolean" &&
        typeof b.expectedVersion === "number" &&
        Number.isSafeInteger(b.expectedVersion),
    );
    version = b.expectedVersion + 1;
    plan.push(
      guard(
        "EXISTS(SELECT 1 FROM workspace_directory WHERE id=? AND version=?)",
        [id, b.expectedVersion],
        "VERSION_CONFLICT",
      ),
      stmt(
        "INSERT INTO workspace_settings VALUES(?,'UNCLASSIFIED',?,?,NULL) ON CONFLICT(w) DO UPDATE SET enabled=excluded.enabled,version=excluded.version",
        id,
        Number(b.enabled),
        version,
      ),
    );
  }
  plan.push(
    stmt(
      "INSERT INTO platform_requests VALUES(?,?,?,?,?,?,?)",
      u.id,
      key,
      hash,
      id,
      version,
      create ? "create" : b.enabled ? "resume" : "stop",
      at,
    ),
  );
  try {
    await db.commit(plan);
  } catch (e) {
    const prev = await replay();
    if (prev) return prev;
    throw e;
  }
  return { id, version };
}

export function initialAccounts(id: string) {
  const plan = [];
  for (const [name, kind] of [
    ["現金", "FUND"],
    ["銀行預金", "FUND"],
    ["売上", "INCOME"],
    ["経費", "EXPENSE"],
    ["未払金", "PAYABLE"],
    ["元入金", "EQUITY"],
  ])
    plan.push(
      stmt(
        "INSERT INTO accounts VALUES(?,?,?,?,1)",
        id,
        crypto.randomUUID(),
        name,
        kind,
      ),
    );
  return plan;
}
