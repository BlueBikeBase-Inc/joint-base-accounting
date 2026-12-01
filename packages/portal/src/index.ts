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
  binding?: string;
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
  const scope =
    " AND ((? IS NULL AND (SELECT count(*) FROM active_group_accounts_view v WHERE v.g=b.g)=1) OR b.id=?)";
  const params = (s: PortalIdentity) => [
    s.group,
    s.timestamp,
    channel,
    s.subject,
    s.binding ?? null,
    s.binding ?? null,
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
    async entry(group: string, time: number, join = false) {
      if (Math.abs(Date.now() - time) > 600000) return null;
      const marker = crypto.randomUUID();
      await db.commit([
        stmt(
          "INSERT INTO group_entries(g,entry,since) SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=? AND last_leave>=?) ON CONFLICT(g) DO NOTHING",
          group,
          marker,
          time,
          group,
          time,
        ),
        ...(join
          ? [
              stmt(
                "UPDATE group_entries SET entry=CASE WHEN EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=group_entries.g AND d.last_leave>=since) THEN ? ELSE entry END,since=?,greeted=1 WHERE g=? AND (greeted=0 OR EXISTS(SELECT 1 FROM line_group_departures WHERE g=? AND last_leave>=since)) AND NOT EXISTS(SELECT 1 FROM line_group_departures WHERE g=? AND last_leave>=?)",
                marker,
                time,
                group,
                group,
                group,
                time,
              ),
              stmt(
                "INSERT INTO group_greetings SELECT ?,g FROM group_entries WHERE g=? AND changes()=1",
                marker,
                group,
              ),
            ]
          : []),
      ]);
      return db.one<{ entry: string }>(
        stmt(
          "SELECT entry FROM group_entries e WHERE g=? AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=e.g AND d.last_leave>=e.since)" +
            (join
              ? " AND EXISTS(SELECT 1 FROM group_greetings WHERE receipt=? AND g=e.g)"
              : ""),
          group,
          ...(join ? [marker] : []),
        ),
      );
    },
    async choices(group: string) {
      return db.all<{ id: string; name: string | null }>(
        stmt(
          "SELECT id,CASE WHEN visible=1 THEN account_name END name FROM active_group_accounts_view WHERE g=? ORDER BY approved_at,id",
          group,
        ),
      );
    },
    async prove(s: PortalIdentity, code: string) {
      if (
        !channel ||
        aligned !== channel ||
        Math.abs(Date.now() - s.timestamp) > 600000
      )
        return false;
      const event = s.event;
      await db.commit([
        stmt(
          "UPDATE group_challenges SET verified=? WHERE hash=? AND verified IS NULL AND used IS NULL AND issued*1000<=? AND expires>unixepoch() AND g=? AND user IN(SELECT id FROM users WHERE provider=? AND subject=?) AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=group_challenges.g AND d.last_leave>=issued*1000)",
          s.timestamp,
          await digest(code),
          s.timestamp,
          s.group,
          channel,
          s.subject,
        ),
        stmt(
          "UPDATE line_webhook_events SET outcome='VERIFIED' WHERE id=? AND changes()=1",
          event,
        ),
      ]);
      return !!(await db.one(
        stmt(
          "SELECT 1 FROM line_webhook_events WHERE id=? AND outcome='VERIFIED'",
          event,
        ),
      ));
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
          "SELECT b.id binding,b.w workspace,m.id member" + identitySQL + scope,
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
      const where = identitySQL + scope + " AND b.id=? AND m.id=?";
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
