import {
  stmt,
  guard,
  type RequestContext,
  type SummaryKind,
  type Store,
} from "../../contracts/src/index.ts";
import { operatingRole } from "../../identity/src/index.ts";
import { summary, jstMonth } from "../../queries/src/index.ts";
import { digest } from "../../shared-kernel/src/index.ts";
export interface PortalIdentity {
  group: string;
  subject: string;
  event: string;
  timestamp: number;
}
export function portal(
  db: Store,
  channel: string,
  aligned: string | undefined,
) {
  // Explicit deployment attestation that login and messaging channels share a LINE provider.
  const identitySQL =
    " FROM line_group_bindings b JOIN members m ON m.w=b.w JOIN users u ON u.id=m.user JOIN line_group_policies p ON p.binding=b.id WHERE EXISTS(SELECT 1 FROM workspace_directory wd WHERE wd.id=b.w AND wd.enabled=1) AND b.g=? AND b.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=b.g AND d.last_leave>=b.approved_at) AND b.approved_at<=? AND u.provider=? AND u.subject=? AND m.status='ACTIVE' AND m." +
    operatingRole;
  const params = (s: PortalIdentity) => [
    s.group,
    s.timestamp,
    channel,
    s.subject,
  ];
  return {
    async claim(id: string, g: string, user: string, correlation: string) {
      const nonce = crypto.randomUUID(),
        rate = await digest(JSON.stringify([g, user]));
      const buckets = [
        await digest("group:" + g),
        await digest("sender:" + user),
      ];
      await db.commit([
        stmt(
          "INSERT INTO line_webhook_events SELECT ?,?,?,unixepoch(),CASE WHEN (SELECT count(*) FROM line_webhook_events WHERE rate_key=? AND received>unixepoch()-60)>=20 OR EXISTS(SELECT 1 FROM webhook_budgets WHERE scope IN (?,?) AND minute=unixepoch()/60 AND used>=60) OR (SELECT count(*) FROM line_webhook_events WHERE received>unixepoch()-60 AND outcome!='LIMITED')>=300 THEN 'LIMITED' ELSE 'CLAIMED' END,? WHERE NOT EXISTS(SELECT 1 FROM processed_events WHERE consumer='line' AND event=?) ON CONFLICT DO NOTHING",
          id,
          nonce,
          rate,
          rate,
          ...buckets,
          correlation,
          id,
        ),
        ...buckets.map((scope) =>
          stmt(
            "INSERT INTO webhook_budgets SELECT ?,unixepoch()/60,1 WHERE EXISTS(SELECT 1 FROM line_webhook_events WHERE id=? AND attempt=? AND outcome='CLAIMED') ON CONFLICT(scope) DO UPDATE SET used=CASE WHEN minute=excluded.minute THEN used+1 ELSE 1 END,minute=excluded.minute",
            scope,
            id,
            nonce,
          ),
        ),
      ]);
      const row = await db.one<{ outcome: string }>(
        stmt(
          "SELECT outcome FROM line_webhook_events WHERE id=? AND attempt=?",
          id,
          nonce,
        ),
      );
      return row?.outcome === "CLAIMED";
    },
    async finish(id: string, outcome: string) {
      await db.commit([
        stmt(
          "UPDATE line_webhook_events SET outcome=? WHERE id=?",
          outcome,
          id,
        ),
      ]);
    },
    async unbound(group: string) {
      return !!(await db.one(
        stmt(
          "SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM line_group_bindings WHERE g=? AND ended_at IS NULL) AND NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=?)",
          group,
          group,
        ),
      ));
    },
    async receive(s: PortalIdentity, code: string, request: string) {
      if (
        !channel ||
        aligned !== channel ||
        Math.abs(Date.now() - s.timestamp) > 600000
      )
        return false;
      const hash = await digest(code);
      const query =
        "UPDATE access_codes SET state='RECEIVED',g=?,received=? WHERE hash=? AND kind='LINK' AND state='ISSUED' AND created*1000<=? AND expires>unixepoch() AND EXISTS(SELECT 1 FROM workspace_directory ws JOIN members m ON m.w=ws.id JOIN users u ON u.id=m.user WHERE ws.id=access_codes.w AND ws.enabled=1 AND m.id=access_codes.issuer AND u.id=access_codes.issued_by AND m.role='OWNER' AND m.status='ACTIVE' AND u.provider=? AND u.subject=?) AND NOT EXISTS(SELECT 1 FROM line_group_bindings WHERE g=? AND ended_at IS NULL) AND NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=? AND last_leave>=?)";
      const audit = crypto.randomUUID();
      await db.commit([
        stmt(
          query,
          s.group,
          s.timestamp,
          hash,
          s.timestamp,
          channel,
          s.subject,
          s.group,
          s.group,
          s.timestamp,
        ),
        stmt(
          "INSERT INTO audit SELECT w,?,issuer,'code.received',id,1,'{}',?,? FROM access_codes WHERE hash=? AND changes()=1",
          audit,
          request,
          new Date().toISOString(),
          hash,
        ),
      ]);
      return !!(await db.one(stmt("SELECT 1 FROM audit WHERE id=?", audit)));
    },
    async resolve(s: PortalIdentity) {
      if (!channel || aligned !== channel) return null;
      return db.one<{ binding: string; workspace: string; member: string }>(
        stmt(
          "SELECT b.id binding,b.w workspace,m.id member" + identitySQL,
          ...params(s),
        ),
      );
    },
    async read(
      s: PortalIdentity,
      kind: SummaryKind | undefined,
      correlationId: string,
    ) {
      const actor = await this.resolve(s);
      if (!actor) return null;
      const where = identitySQL + " AND b.id=? AND m.id=?";
      const args = [...params(s), actor.binding, actor.member];
      const gate = { sql: "EXISTS(SELECT 1" + where + ")", args };
      const c: RequestContext = { ...actor, correlationId, gate };
      const allowed = kind
        ? await db.one(
            stmt(
              "SELECT 1" +
                where +
                " AND EXISTS(SELECT 1 FROM json_each(p.scopes) WHERE value=?)",
              ...args,
              kind,
            ),
          )
        : null;
      const publicGate = {
        sql:
          "EXISTS(SELECT 1" +
          where +
          " AND EXISTS(SELECT 1 FROM json_each(p.scopes) WHERE value=?))",
        args: [...args, kind ?? ""],
      };
      const data =
        kind && allowed
          ? await summary(db, { ...c, gate: publicGate }, kind, jstMonth())
          : null;
      // Recheck binding, role and field-publication grant in the transaction authorizing this reply.
      const finalGate = data ? publicGate : gate;
      await db.commit([
        guard(finalGate.sql, finalGate.args, "PERMISSION_DENIED"),
        stmt(
          "INSERT INTO audit VALUES(?,?,?,?,?,1,?,?,?)",
          actor.workspace,
          crypto.randomUUID(),
          actor.member,
          "bot.query",
          actor.binding,
          JSON.stringify({ kind: kind ?? "link", published: !!data }),
          correlationId,
          new Date().toISOString(),
        ),
      ]);
      return { binding: actor.binding, data };
    },
    async departed(
      group: string,
      timestamp: number,
      id: string,
      correlation: string,
    ) {
      const attempt = crypto.randomUUID();
      await db.commit([
        stmt(
          "INSERT INTO line_webhook_events SELECT ?,?, '',unixepoch(),'DEPARTED',? WHERE NOT EXISTS(SELECT 1 FROM processed_events WHERE consumer='line' AND event=?) ON CONFLICT DO NOTHING",
          id,
          attempt,
          correlation,
          id,
        ),
        stmt(
          "INSERT INTO line_group_departures SELECT ?,? WHERE EXISTS(SELECT 1 FROM line_webhook_events WHERE id=? AND attempt=?) ON CONFLICT(g) DO UPDATE SET last_leave=max(last_leave,excluded.last_leave)",
          group,
          timestamp,
          id,
          attempt,
        ),
        stmt(
          "UPDATE access_codes SET state='INVALID' WHERE g=? AND kind='LINK' AND state='RECEIVED' AND received<=? AND EXISTS(SELECT 1 FROM line_webhook_events WHERE id=? AND attempt=?)",
          group,
          timestamp,
          id,
          attempt,
        ),
        stmt(
          "DELETE FROM line_group_observations WHERE g=? AND observed<=? AND EXISTS(SELECT 1 FROM line_webhook_events WHERE id=? AND attempt=?)",
          group,
          timestamp,
          id,
          attempt,
        ),
      ]);
    },
  };
}
export type PortalPort = ReturnType<typeof portal>;
