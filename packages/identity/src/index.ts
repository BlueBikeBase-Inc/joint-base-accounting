import {
  guard,
  stmt,
  type Actor,
  type Store,
} from "../../contracts/src/index.ts";
import { digest, requireThat, string } from "../../shared-kernel/src/index.ts";
const active =
  "SELECT 1 FROM members m JOIN sessions s ON s.user=m.user WHERE EXISTS(SELECT 1 FROM workspace_directory wd WHERE wd.id=m.w AND wd.enabled=1) AND m.w=? AND m.id=? AND s.hash=? AND m.status='ACTIVE' AND s.revoked IS NULL AND s.expires>unixepoch()";
export function authorize(a: Actor, owner = false) {
  return guard(
    "EXISTS(" +
      active +
      (owner ? " AND role='OWNER'" : " AND " + operatingRole) +
      ")",
    [a.workspace, a.member, a.session],
    "PERMISSION_DENIED",
  );
}
export async function actor(db: Store, w: string, token: string) {
  const session = await digest(token);
  const m = await db.one<{ id: string }>(
    stmt(
      "SELECT m.id FROM members m JOIN sessions s ON s.user=m.user WHERE EXISTS(SELECT 1 FROM workspace_directory wd WHERE wd.id=m.w AND wd.enabled=1) AND m.w=? AND s.hash=? AND s.revoked IS NULL AND s.expires>unixepoch() AND m.status='ACTIVE'",
      w,
      session,
    ),
  );
  requireThat(m, "MEMBERSHIP_NOT_APPROVED");
  return { workspace: w, member: m.id, session };
}
export async function login(
  db: Store,
  token: string,
  channel: string,
  verify = fetch,
) {
  requireThat(channel, "POLICY_UNCONFIGURED");
  const response = await verify("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    body: new URLSearchParams({ id_token: token, client_id: channel }),
  });
  requireThat(response.ok, "AUTHENTICATION_REQUIRED");
  const c = (await response.json()) as Record<string, unknown>;
  requireThat(
    c.iss === "https://access.line.me" &&
      c.aud === channel &&
      typeof c.exp === "number" &&
      c.exp > Date.now() / 1000 &&
      typeof c.sub === "string" &&
      c.sub.length,
    "AUTHENTICATION_REQUIRED",
  );
  const secret = crypto.randomUUID() + crypto.randomUUID();
  await db.commit([
    stmt(
      "INSERT INTO users VALUES(?,?,?) ON CONFLICT(provider,subject) DO NOTHING",
      crypto.randomUUID(),
      channel,
      c.sub,
    ),
    ...(typeof c.name === "string" && c.name.trim()
      ? [
          stmt(
            "INSERT INTO member_profiles SELECT id,? FROM users WHERE provider=? AND subject=? ON CONFLICT(user) DO UPDATE SET name=excluded.name",
            c.name.trim().slice(0, 100),
            channel,
            c.sub,
          ),
        ]
      : []),
    stmt(
      "INSERT INTO sessions SELECT ?,id,unixepoch()+28800,NULL FROM users WHERE provider=? AND subject=?",
      await digest(secret),
      channel,
      c.sub,
    ),
  ]);
  return secret;
}
export function membershipChange(
  a: Actor,
  id: string,
  operation: string,
  version: number,
  role: unknown,
) {
  const transition: Record<string, [string, string]> = {
    approve: ["PENDING", "ACTIVE"],
    suspend: ["ACTIVE", "SUSPENDED"],
    reject: ["PENDING", "REJECTED"],
    leave: ["ACTIVE", "LEFT"],
    role: ["ACTIVE", "ACTIVE"],
  };
  const states = transition[operation];
  requireThat(states);
  const changeRole = operation === "approve" || operation === "role";
  if (changeRole) requireThat(role === "OPERATOR" || role === "VIEWER");
  return [
    authorize(a, true),
    stmt(
      "UPDATE members SET status=?,role=coalesce(?,role),version=version+1 WHERE w=? AND id=? AND version=? AND status=? AND role!=?",
      states[1],
      changeRole ? String(role) : null,
      a.workspace,
      string(id),
      version,
      states[0],
      "OWNER",
    ),
    guard("changes()=1", [], "VERSION_CONFLICT"),
  ];
}
export function readGate(a: Actor, owner = false) {
  return {
    sql:
      "EXISTS(" +
      active +
      (owner ? " AND role='OWNER'" : " AND " + operatingRole) +
      ")",
    args: [a.workspace, a.member, a.session],
  };
}
export async function join(
  db: Store,
  w: string,
  u: { id: string; hash: string },
  key: string,
  requestId: string,
  invite: string,
) {
  requireThat(key.length <= 128);
  const hash = await digest(invite);
  const session = guard(
    "EXISTS(SELECT 1 FROM sessions WHERE hash=? AND user=? AND expires>unixepoch() AND revoked IS NULL)",
    [u.hash, u.id],
    "PERMISSION_DENIED",
  );
  await db.commit([
    session,
    guard(
      "NOT EXISTS(SELECT 1 FROM line_group_bindings WHERE w=? AND ended_at IS NULL)",
      [w],
      "PERMISSION_DENIED",
    ),
    guard(
      "EXISTS(SELECT 1 FROM workspace_directory WHERE id=? AND enabled=1)",
      [w],
      "PERMISSION_DENIED",
    ),
    guard(
      "EXISTS(SELECT 1 FROM access_codes c JOIN members m ON m.w=c.w AND m.id=c.issuer WHERE c.hash=? AND c.w=? AND c.kind='INVITE' AND c.issued_by=m.user AND m.role='OWNER' AND m.status='ACTIVE' AND ((c.state='ISSUED' AND c.expires>unixepoch() AND NOT EXISTS(SELECT 1 FROM members WHERE w=c.w AND user=?)) OR (c.state='USED' AND c.g=? AND EXISTS(SELECT 1 FROM join_results WHERE w=c.w AND user=? AND key=?))))",
      [hash, w, u.id, u.id, u.id, key],
      "PERMISSION_DENIED",
    ),
    stmt(
      "UPDATE access_codes SET state='USED',g=? WHERE hash=? AND w=? AND state='ISSUED'",
      u.id,
      hash,
      w,
    ),
    stmt(
      "INSERT INTO members(w,id,user,role,status) VALUES(?,?,?,'VIEWER','PENDING') ON CONFLICT(w,user) DO NOTHING",
      w,
      crypto.randomUUID(),
      u.id,
    ),
    stmt(
      "INSERT INTO audit SELECT w,?,id,'member.joined',id,version,'{}',?,? FROM members WHERE w=? AND user=? AND changes()=1",
      crypto.randomUUID(),
      requestId,
      new Date().toISOString(),
      w,
      u.id,
    ),
    stmt(
      "INSERT INTO outbox(id,w,event) SELECT id,w,json_object('eventId',id,'eventType','member.joined','schemaVersion',1,'workspaceId',w,'aggregateId',target,'aggregateVersion',1,'occurredAt',at,'correlationId',request,'payload',json('{}')) FROM audit WHERE w=? AND request=? AND action='member.joined' ON CONFLICT DO NOTHING",
      w,
      requestId,
    ),
    stmt(
      "INSERT INTO join_results SELECT w,user,?,json_object('id',id,'status',status,'version',version) FROM members WHERE w=? AND user=? ON CONFLICT(w,user,key) DO NOTHING",
      key,
      w,
      u.id,
    ),
  ]);
  const row = await db.one<{ result: string }>(
    stmt(
      "SELECT result FROM join_results WHERE w=? AND user=? AND key=?",
      w,
      u.id,
      key,
    ),
  );
  requireThat(row, "INTERNAL_ERROR");
  return JSON.parse(row.result);
}

export { webhook, verifySignature } from "./webhook.ts";
export const operatingRole = "role IN ('OWNER','OPERATOR')";
export { platform, isAdmin } from "./platform.ts";

export { initialAccounts } from "./platform.ts";
export function viewerGate(a: Actor) {
  return {
    sql: "EXISTS(" + active + " AND role='VIEWER')",
    args: [a.workspace, a.member, a.session],
  };
}
export {
  assertLineMember,
  verifyGroup,
  workspaceGate,
  groupGate,
  within,
  commandPermission,
  readPermission,
  operations,
  type VerifiedGroup,
} from "./group-access.ts";
