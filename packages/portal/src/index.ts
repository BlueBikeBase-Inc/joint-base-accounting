import { stmt, type Store } from "../../contracts/src/index.ts";
import { digest } from "../../shared-kernel/src/index.ts";
export function portal(db: Store) {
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
    async memberLeft(g: string, subjects: string[], at: number) {
      if (subjects.length)
        await db.commit(
          subjects.map((s) =>
            stmt(
              "INSERT INTO member_departures VALUES(?,?,?) ON CONFLICT(g,subject) DO UPDATE SET at=max(at,excluded.at)",
              g,
              s,
              at,
            ),
          ),
        );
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
