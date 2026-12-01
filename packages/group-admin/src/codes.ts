import {
  stmt,
  guard,
  type Store,
  type Actor,
} from "../../contracts/src/index.ts";
import { requireThat, digest } from "../../shared-kernel/src/index.ts";
import { authorize } from "../../identity/src/index.ts";
export async function issueCode(
  db: Store,
  a: Actor,
  kind: "LINK" | "INVITE",
  request: string,
  key: string = crypto.randomUUID(),
) {
  const auth = authorize(a, true);
  requireThat(key.length > 0 && key.length <= 128);
  await db.commit([auth]);
  const replay = async () => {
    const row = await db.one<{ id: string; kind: string }>(
      stmt(
        "SELECT c.id,c.kind FROM code_issues k JOIN access_codes c ON c.id=k.id WHERE k.w=? AND k.m=? AND k.key=?",
        a.workspace,
        a.member,
        key,
      ),
    );
    if (!row) return null;
    await db.commit([auth]);
    requireThat(row.kind === kind, "IDEMPOTENCY_CONFLICT");
    return { id: row.id, code: null };
  };
  const prior = await replay();
  if (prior) return prior;
  const id = crypto.randomUUID(),
    code = crypto.randomUUID().replaceAll("-", ""),
    hash = await digest(code);
  try {
    await db.commit([
      auth,
      guard(
        "(SELECT count(*) FROM access_codes WHERE w=? AND issuer=? AND created>unixepoch()-600)<10",
        [a.workspace, a.member],
        "RATE_LIMITED",
      ),
      stmt(
        "UPDATE access_codes SET state='CANCELLED' WHERE w=? AND issuer=? AND kind=? AND state IN ('ISSUED','RECEIVED')",
        a.workspace,
        a.member,
        kind,
      ),
      stmt(
        "INSERT INTO access_codes(id,hash,w,issuer,issued_by,kind,state,created,expires) VALUES(?,?,?,?,(SELECT user FROM members WHERE w=? AND id=?),?,'ISSUED',unixepoch(),unixepoch()+600)",
        id,
        hash,
        a.workspace,
        a.member,
        a.workspace,
        a.member,
        kind,
      ),
      stmt(
        "INSERT INTO audit VALUES(?,?,?,'code.issued',?,1,?,?,?)",
        a.workspace,
        crypto.randomUUID(),
        a.member,
        id,
        JSON.stringify({ kind }),
        request,
        new Date().toISOString(),
      ),
      stmt(
        "INSERT INTO code_issues VALUES(?,?,?,?)",
        a.workspace,
        a.member,
        key,
        id,
      ),
    ]);
  } catch (e) {
    const prior = await replay();
    if (prior) return prior;
    throw e;
  }
  return { id, code };
}
export async function linkAction(
  db: Store,
  a: Actor,
  id: string,
  action: string,
  request: string,
  token: string,
  send = fetch,
  displayedName?: string,
) {
  const auth = authorize(a, true);
  await db.commit([auth]);
  const row = await db.one<{ g: string; name: string | null; state: string }>(
    stmt(
      "SELECT * FROM access_codes WHERE w=? AND issuer=? AND id=? AND kind='LINK' AND expires>unixepoch()",
      a.workspace,
      a.member,
      id,
    ),
  );
  requireThat(row, "PERMISSION_DENIED");
  const plan = [auth];
  const common = "w=? AND issuer=? AND id=? AND expires>unixepoch()";
  if (action === "cancel") {
    plan.push(
      stmt(
        "UPDATE access_codes SET state='CANCELLED' WHERE " +
          common +
          " AND state IN ('ISSUED','RECEIVED')",
        a.workspace,
        a.member,
        id,
      ),
    );
  } else {
    requireThat(
      row.state === "RECEIVED" && row.g && token,
      "PERMISSION_DENIED",
    );
    const name = await liveGroup(row.g, token, send);
    if (action === "inspect") {
      plan.push(
        stmt(
          "UPDATE access_codes SET name=? WHERE " +
            common +
            " AND state='RECEIVED'",
          name,
          a.workspace,
          a.member,
          id,
        ),
      );
    } else {
      requireThat(
        action === "confirm" &&
          row.name === name &&
          (displayedName === undefined || displayedName === name),
        "VERSION_CONFLICT",
      );
      plan.push(
        stmt(
          "UPDATE access_codes SET state='USED' WHERE " +
            common +
            " AND state='RECEIVED' AND name=? AND NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=access_codes.g AND last_leave>=access_codes.received) AND NOT EXISTS(SELECT 1 FROM line_group_bindings WHERE g=access_codes.g AND ended_at IS NULL)",
          a.workspace,
          a.member,
          id,
          name,
        ),
      );
    }
  }
  plan.push(guard("changes()=1", [], "VERSION_CONFLICT"));
  if (action === "confirm") {
    plan.push(
      stmt(
        "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,?,?,?,?)",
        id,
        row.g,
        a.workspace,
        a.member,
        Date.now(),
      ),
      stmt("INSERT INTO line_group_policies(binding) VALUES(?)", id),
      stmt(
        "INSERT INTO group_names VALUES(?,?) ON CONFLICT(binding) DO UPDATE SET name=excluded.name",
        id,
        row.name,
      ),
    );
  }
  plan.push(
    stmt(
      "INSERT INTO audit VALUES(?,?,?,?,?,1,'{}',?,?)",
      a.workspace,
      crypto.randomUUID(),
      a.member,
      "code." + action,
      id,
      request,
      new Date().toISOString(),
    ),
  );
  await db.commit(plan);
  return { id };
}

export async function liveGroup(
  group: string,
  token: string,
  send: typeof fetch,
) {
  const base = "https://api.line.me/v2/bot/group/" + encodeURIComponent(group),
    options = { headers: { authorization: "Bearer " + token } };
  const result = await send(base + "/summary", options);
  if (result.ok) {
    const data = (await result.json()) as {
      groupId: string;
      groupName?: string;
    };
    requireThat(data.groupId === group, "PERMISSION_DENIED");
    return typeof data.groupName === "string"
      ? data.groupName.trim().slice(0, 256)
      : "";
  }
  // An independent successful group-scoped call is required to confirm membership without a display name.
  const count = await send(base + "/members/count", options);
  requireThat(count.ok, "PERMISSION_DENIED");
  const data = (await count.json()) as { count: number };
  requireThat(
    Number.isSafeInteger(data.count) && data.count > 0,
    "PERMISSION_DENIED",
  );
  return "";
}
export async function refreshName(
  db: Store,
  a: Actor,
  id: string,
  token: string,
) {
  const auth = authorize(a, true);
  await db.commit([auth]);
  const sql =
    "SELECT g FROM line_group_bindings b WHERE w=? AND id=? AND ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=b.g AND last_leave>=b.approved_at)";
  const row = await db.one<{ g: string }>(stmt(sql, a.workspace, id));
  requireThat(row && token, "PERMISSION_DENIED");
  const name = await liveGroup(row.g, token, fetch);
  await db.commit([
    auth,
    guard("EXISTS(" + sql + ")", [a.workspace, id], "PERMISSION_DENIED"),
    stmt(
      "INSERT INTO group_names VALUES(?,?) ON CONFLICT(binding) DO UPDATE SET name=excluded.name",
      id,
      name,
    ),
  ]);
  return { id };
}
