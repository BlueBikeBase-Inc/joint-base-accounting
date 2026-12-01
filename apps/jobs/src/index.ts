import {
  stmt,
  type Store,
  type EventEnvelope,
} from "../../../packages/contracts/src/index.ts";
import {
  d1,
  type Database,
} from "../../../packages/infrastructure/src/index.ts";
import {
  groupNotifications,
  dispatched,
  delivered,
} from "../../../packages/notification/src/index.ts";
import {
  quarantineExpired,
  type Bucket,
} from "../../../packages/evidence/src/index.ts";
import { assertLineMember } from "../../../packages/identity/src/index.ts";
interface Queue {
  send(body: { eventId: string }): Promise<void>;
}
export async function dispatch(db: Store, queue: Queue) {
  const events = await db.all<{ id: string }>(
    stmt("SELECT id FROM outbox WHERE sent=0 ORDER BY rowid LIMIT 50"),
  );
  for (const row of events) {
    await queue.send({ eventId: row.id });
    await db.commit([dispatched(row.id)]);
  }
}
export async function collect(db: Store, files: Bucket) {
  // Quarantine is a tombstone. Repeat object deletion to handle a stalled upload finishing late.
  await db.commit([quarantineExpired()]);
  const stale = await db.all<{ object_key: string }>(
    stmt(
      "SELECT object_key FROM evidence WHERE status='QUARANTINE' ORDER BY object_key",
    ),
  );
  for (const row of stale) await files.delete(row.object_key);
}
interface Message {
  body: { eventId: string };
  ack(): void;
  retry(options: { delaySeconds: number }): void;
  attempts: number;
}
interface Env {
  DB: Database;
  FILES: Bucket;
  EVENTS: Queue;
  LINE_ACCESS_TOKEN: string;
  LINE_LIFF_URL: string;
  LINE_CHANNEL_ID: string;
  LINE_SAME_PROVIDER_LOGIN_CHANNEL: string;
}
export async function deliver(
  db: Store,
  eventId: string,
  token: string,
  send = fetch,
  loginChannel?: string,
  botProviderLoginChannel?: string,
) {
  // Recipients must be provisioned from a verified notification identity with explicit opt-in.
  const selection =
    "SELECT d.recipient,d.retry_key,b.g FROM deliveries d JOIN outbox o ON o.id=d.event JOIN notification_links n ON n.w=o.w AND n.destination=d.recipient JOIN members m ON m.w=n.w AND m.id=n.member JOIN users u ON u.id=m.user AND u.subject=n.destination JOIN active_group_accounts_view b ON b.w=o.w WHERE u.provider=? AND b.approved_at<=round(unixepoch(json_extract(o.event,'$.occurredAt'),'subsec')*1000) AND NOT EXISTS(SELECT 1 FROM held_deliveries h WHERE h.event=d.event) AND (json_extract(o.event,'$.eventType')!='member.joined' OR m.role='OWNER') AND d.event=? AND d.status='PENDING' AND m.status='ACTIVE' AND n.enabled=1";
  if (!loginChannel || loginChannel !== botProviderLoginChannel)
    throw Error("LINE_PROVIDER_CONFIGURATION");
  const recipients = await db.all<{ recipient: string }>(
    stmt(selection, loginChannel, eventId),
  );
  for (const candidate of recipients) {
    const row = await db.one<{
      recipient: string;
      retry_key: string;
      g: string;
    }>(
      stmt(
        selection + " AND d.recipient=?",
        loginChannel,
        eventId,
        candidate.recipient,
      ),
    );
    if (!row) continue;
    const checked = Date.now();
    await assertLineMember(row.g, row.recipient, token);
    if (
      !(await db.one(
        stmt(
          selection +
            " AND d.recipient=? AND b.g=? AND NOT EXISTS(SELECT 1 FROM member_departures x WHERE x.g=b.g AND x.subject=d.recipient AND x.at>=?)",
          loginChannel,
          eventId,
          row.recipient,
          row.g,
          checked,
        ),
      ))
    )
      continue;
    const result = await send("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        "x-line-retry-key": row.retry_key,
      },
      body: JSON.stringify({
        to: row.recipient,
        messages: [
          {
            type: "text",
            text: "共同拠点の更新があります。会計アプリでご確認ください。",
          },
        ],
      }),
    });
    if (
      !result.ok &&
      !(
        result.status === 409 &&
        result.headers.has("x-line-accepted-request-id")
      )
    )
      throw new Error("DELIVERY_FAILED");
    await db.commit([delivered(eventId, row.recipient)]);
  }
}
export default {
  async scheduled(_: unknown, env: Env) {
    const db = d1(env.DB);
    await db.commit([
      stmt(
        "UPDATE access_codes SET state='EXPIRED' WHERE state IN ('ISSUED','RECEIVED') AND expires<=unixepoch()",
      ),
      stmt("DELETE FROM webhook_budgets WHERE minute<unixepoch()/60-1"),
    ]);
    await dispatch(db, env.EVENTS);
    await collect(db, env.FILES);
  },
  async queue(batch: { messages: Message[] }, env: Env) {
    for (const msg of batch.messages) {
      try {
        await deliver(
          d1(env.DB),
          msg.body.eventId,
          env.LINE_ACCESS_TOKEN,
          fetch,
          env.LINE_CHANNEL_ID,
          env.LINE_SAME_PROVIDER_LOGIN_CHANNEL,
        );
        await groupNotifications(
          d1(env.DB),
          msg.body.eventId,
          env.LINE_ACCESS_TOKEN,
          env.LINE_LIFF_URL,
        );
        msg.ack();
      } catch {
        msg.retry({
          delaySeconds: Math.min(3600, 2 ** Math.min(msg.attempts, 10)),
        });
      }
    }
  },
};
