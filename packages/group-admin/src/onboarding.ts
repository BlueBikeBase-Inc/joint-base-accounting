import { guard, stmt, type Store } from "../../contracts/src/index.ts";
import { digest, requireThat, string } from "../../shared-kernel/src/index.ts";
import { liveGroup } from "./codes.ts";
import { initialAccounts } from "../../identity/src/index.ts";
type User = { id: string; hash: string };
const session =
  "EXISTS(SELECT 1 FROM sessions WHERE user=? AND hash=? AND expires>unixepoch() AND revoked IS NULL)";
const live =
  "NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=e.g AND d.last_leave>=e.since)";
const eligible =
  "c.user=? AND c.used IS NULL AND c.verified IS NOT NULL AND c.expires>unixepoch() AND " +
  live;
const source =
  " FROM group_challenges c JOIN group_entries e ON e.g=c.g WHERE ";
export async function onboarding(
  db: Store,
  u: User,
  route: string,
  b: Record<string, unknown> | null,
  accessToken = "",
) {
  const auth = guard(session, [u.id, u.hash], "PERMISSION_DENIED"),
    admin = guard(
      "EXISTS(SELECT 1 FROM platform_admins WHERE user=?)",
      [u.id],
      "PERMISSION_DENIED",
    );
  await db.commit([auth]);
  if (route === "limits") {
    await db.commit([auth, admin]);
    if (!b)
      return db.one(
        stmt(
          "SELECT l.*,s.version,s.representatives FROM onboarding_limits l JOIN rollout_settings s USING(id) WHERE " +
            session +
            " AND EXISTS(SELECT 1 FROM platform_admins WHERE user=?)",
          u.id,
          u.hash,
          u.id,
        ),
      );
    const caps = ["workspaces", "per_group", "members", "groups"].map((k) => {
      const value = b[k];
      requireThat(
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
      );
      return value;
    });
    requireThat(
      caps[1] <= 10 &&
        typeof b.representatives === "boolean" &&
        typeof b.version === "number" &&
        Number.isSafeInteger(b.version),
    );
    await db.commit([
      auth,
      admin,
      stmt(
        "UPDATE rollout_settings SET representatives=?,version=version+1 WHERE id=1 AND version=?",
        Number(b.representatives),
        b.version,
      ),
      guard("changes()=1", [], "VERSION_CONFLICT"),
      stmt(
        "UPDATE onboarding_limits SET workspaces=?,per_group=?,members=?,groups=? WHERE id=1",
        ...caps,
      ),
      stmt(
        "INSERT INTO rollout_changes VALUES(?,?,?,unixepoch())",
        b.version + 1,
        u.id,
        JSON.stringify({ caps, representatives: b.representatives }),
      ),
    ]);
    return { version: b.version + 1 };
  }
  if (route === "requests") {
    await db.commit([admin]);
    return db.all(
      stmt(
        "SELECT r.id,r.user applicantId,r.name,r.purpose,r.mode,p.name applicant,coalesce((SELECT name FROM creation_group_labels WHERE request=r.id),'LINEグループ') groupName FROM creation_requests r LEFT JOIN member_profiles p ON p.user=r.user WHERE r.w IS NULL AND r.approved_by IS NULL AND " +
          session +
          " AND EXISTS(SELECT 1 FROM platform_admins WHERE user=?) ORDER BY r.rowid LIMIT 100",
        u.id,
        u.hash,
        u.id,
      ),
    );
  }
  if (route === "approve" && b) {
    await db.commit([
      auth,
      admin,
      stmt(
        "UPDATE creation_requests SET approved_by=? WHERE id=? AND approved_by IS NULL AND w IS NULL AND (EXISTS(SELECT 1 FROM platform_admins p WHERE p.user=creation_requests.user) OR EXISTS(SELECT 1 FROM rollout_settings WHERE representatives=1))",
        u.id,
        string(b.id),
      ),
      guard("changes()=1", [], "VERSION_CONFLICT"),
    ]);
    return { approved: true };
  }
  if (route.startsWith("entry/") && !b) {
    const entry = route.slice(6);
    const row = await db.one(
      stmt(
        "SELECT e.entry,coalesce((SELECT name FROM group_names n JOIN active_group_accounts_view a ON a.id=n.binding WHERE a.g=e.g LIMIT 1),'LINEグループ') groupName FROM group_entries e WHERE entry=? AND " +
          live,
        entry,
      ),
    );
    requireThat(row, "PERMISSION_DENIED");
    return {
      ...row,
      accounts: await db.all(
        stmt(
          "SELECT a.id binding,CASE WHEN m.status='ACTIVE' THEN a.w END w,CASE WHEN visible=1 OR m.status='ACTIVE' THEN account_name END name,m.status FROM active_group_accounts_view a LEFT JOIN members m ON m.w=a.w AND m.user=? WHERE a.entry=? ORDER BY a.approved_at,a.id",
          u.id,
          entry,
        ),
      ),
      requests: await db.all(
        stmt(
          "SELECT r.id,r.name,r.w,r.approved_by IS NOT NULL approved FROM creation_requests r JOIN group_entries e ON r.g=e.g WHERE e.entry=? AND r.user=? ORDER BY r.rowid DESC LIMIT 10",
          entry,
          u.id,
        ),
      ),
    };
  }
  requireThat(b);
  const id = crypto.randomUUID();
  if (route === "challenge") {
    const kind = string(b.kind),
      binding = kind === "JOIN" ? string(b.binding) : null;
    requireThat(kind === "JOIN" || kind === "CREATE");
    const target = b.request ? string(b.request) : null;
    requireThat(!target || kind === "CREATE");
    const code = crypto.randomUUID().replaceAll("-", "");
    await db.commit([
      auth,
      guard(
        "(SELECT count(*) FROM group_challenges WHERE user=? AND issued>unixepoch()-600)<10 AND (SELECT count(*) FROM group_challenges WHERE issued>unixepoch()-600)<300",
        [u.id],
        "RATE_LIMITED",
      ),
      stmt(
        "INSERT INTO group_challenges SELECT ?,?,?,e.g,?,?,unixepoch(),unixepoch()+600,NULL,NULL FROM group_entries e WHERE entry=? AND " +
          live +
          " AND (? IS NULL OR EXISTS(SELECT 1 FROM active_group_accounts_view a WHERE a.g=e.g AND a.id=?))",
        id,
        await digest(code),
        u.id,
        kind,
        binding,
        string(b.entry),
        binding,
        binding,
      ),
      guard("changes()=1", [], "PERMISSION_DENIED"),
      ...(target
        ? [
            stmt(
              "INSERT INTO confirm_targets SELECT ?,r.id FROM creation_requests r JOIN group_challenges c ON c.g=r.g AND c.user=r.user WHERE c.id=? AND r.id=? AND r.w IS NULL AND r.approved_by IS NOT NULL",
              id,
              id,
              target,
            ),
            guard("changes()=1", [], "PERMISSION_DENIED"),
          ]
        : []),
    ]);
    return { id, code };
  }
  const proof = string(b.proof);
  const row = await db.one<{ g: string; kind: string; binding: string }>(
    stmt("SELECT c.*" + source + eligible + " AND c.id=?", u.id, proof),
  );
  requireThat(row, "PERMISSION_DENIED");
  const plan = [
    auth,
    guard(
      "EXISTS(SELECT 1" + source + eligible + " AND c.id=?)",
      [u.id, proof],
      "PERMISSION_DENIED",
    ),
    stmt("UPDATE group_challenges SET used=unixepoch() WHERE id=?", proof),
  ];
  if (route === "request" && row.kind === "CREATE") {
    plan.push(
      guard(
        "NOT EXISTS(SELECT 1 FROM confirm_targets WHERE proof=?)",
        [proof],
        "PERMISSION_DENIED",
      ),
    );
    const name = string(b.name).trim(),
      purpose = string(b.purpose).trim();
    requireThat(
      name &&
        name.length <= 100 &&
        purpose &&
        purpose.length <= 300 &&
        (b.mode === "TRIAL" || b.mode === "LIVE"),
    );
    plan.push(
      stmt(
        "INSERT INTO creation_requests VALUES(?,?,?,?,?,?,?,NULL,NULL)",
        proof,
        u.id,
        row.g,
        name,
        purpose,
        b.mode,
        Number(b.publish === true),
      ),
    );
    const label = await liveGroup(row.g, accessToken, fetch);
    requireThat(label, "PERMISSION_DENIED");
    plan.push(
      stmt("INSERT INTO creation_group_labels VALUES(?,?)", proof, label),
    );
    await db.commit(plan);
    return { id: proof };
  }
  const now = new Date().toISOString(),
    member = crypto.randomUUID();
  let w: string, action: string;
  if (route === "create" && row.kind === "CREATE") {
    const request = string(b.id);
    plan.push(
      guard(
        "EXISTS(SELECT 1 FROM confirm_targets WHERE proof=? AND request=?)",
        [proof, request],
        "PERMISSION_DENIED",
      ),
    );
    const req = await db.one<{ name: string; mode: string; publish: number }>(
      stmt(
        "SELECT * FROM creation_requests WHERE id=? AND user=? AND g=? AND approved_by IS NOT NULL AND w IS NULL",
        request,
        u.id,
        row.g,
      ),
    );
    requireThat(req, "PERMISSION_DENIED");
    w = id;
    action = "workspace.created";
    plan.push(
      guard(
        "EXISTS(SELECT 1 FROM creation_requests r JOIN platform_admins p ON p.user=r.approved_by WHERE r.id=? AND r.user=? AND r.g=? AND r.w IS NULL AND (EXISTS(SELECT 1 FROM platform_admins a WHERE a.user=r.user) OR EXISTS(SELECT 1 FROM rollout_settings WHERE representatives=1)))",
        [request, u.id, row.g],
        "PERMISSION_DENIED",
      ),
      guard(
        "NOT EXISTS(SELECT 1 FROM line_group_departures d JOIN group_challenges c ON c.g=d.g WHERE c.id=? AND d.last_leave>=c.issued*1000)",
        [request],
        "PERMISSION_DENIED",
      ),
      guard(
        "EXISTS(SELECT 1 FROM onboarding_limits WHERE (SELECT count(*) FROM workspaces)<workspaces AND (SELECT count(*) FROM line_group_bindings WHERE g=? AND ended_at IS NULL)<per_group AND ((SELECT count(DISTINCT g) FROM line_group_bindings WHERE ended_at IS NULL)<groups OR EXISTS(SELECT 1 FROM line_group_bindings WHERE g=? AND ended_at IS NULL)))",
        [row.g, row.g],
        "RATE_LIMITED",
      ),
      guard(
        "NOT EXISTS(SELECT 1 FROM active_group_accounts_view WHERE g=? AND account_name=?)",
        [row.g, req.name],
        "VERSION_CONFLICT",
      ),
      stmt("INSERT INTO workspaces VALUES(?,?,NULL)", w, req.name),
      stmt(
        "INSERT INTO workspace_settings VALUES(?,?,1,1,?)",
        w,
        req.mode,
        now,
      ),
      stmt(
        "INSERT INTO members VALUES(?,?,?,'OWNER','ACTIVE',1)",
        w,
        member,
        u.id,
      ),
      ...initialAccounts(w),
      stmt(
        "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,?,?,?,?)",
        id,
        row.g,
        w,
        member,
        Date.now(),
      ),
      stmt(
        "INSERT INTO group_names SELECT ?,name FROM creation_group_labels WHERE request=?",
        id,
        request,
      ),
      stmt("INSERT INTO onboarding_names VALUES(?,?)", id, req.publish),
      stmt(
        "INSERT INTO line_group_policies(binding,topics) VALUES(?,'[\"workspace.created\"]')",
        id,
      ),
      stmt("UPDATE creation_requests SET w=? WHERE id=?", w, request),
    );
  } else if (route === "join" && row.kind === "JOIN") {
    const account = await db.one<{ w: string }>(
      stmt(
        "SELECT w FROM active_group_accounts_view WHERE id=? AND g=?",
        row.binding,
        row.g,
      ),
    );
    requireThat(account, "PERMISSION_DENIED");
    w = account.w;
    action = "member.joined";
    plan.push(
      guard(
        "EXISTS(SELECT 1 FROM active_group_accounts_view WHERE id=? AND w=? AND g=?)",
        [row.binding, w, row.g],
        "PERMISSION_DENIED",
      ),
      guard(
        "EXISTS(SELECT 1 FROM onboarding_limits WHERE (SELECT count(*) FROM members WHERE w=? AND status IN ('ACTIVE','PENDING'))<members)",
        [w],
        "RATE_LIMITED",
      ),
      guard(
        "NOT EXISTS(SELECT 1 FROM members WHERE w=? AND user=?)",
        [w, u.id],
        "VERSION_CONFLICT",
      ),
      stmt(
        "INSERT INTO members VALUES(?,?,?,'VIEWER','PENDING',1)",
        w,
        member,
        u.id,
      ),
    );
  } else {
    throw Error("PERMISSION_DENIED");
  }
  plan.push(
    stmt(
      "INSERT INTO audit VALUES(?,?,?,?,?,1,'{}',?,?)",
      w,
      crypto.randomUUID(),
      member,
      action,
      action === "member.joined" ? member : w,
      id,
      now,
    ),
    stmt(
      "INSERT INTO outbox(id,w,event) VALUES(?,?,json_object('eventId',?,'workspaceId',?,'schemaVersion',1,'eventType',?,'aggregateId',?,'aggregateVersion',1,'occurredAt',?,'correlationId',?,'payload',json('{}')))",
      id,
      w,
      id,
      w,
      action,
      action === "member.joined" ? member : w,
      now,
      id,
    ),
  );
  await db.commit(plan);
  return { workspace: w };
}
