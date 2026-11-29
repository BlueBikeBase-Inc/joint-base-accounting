import {
  stmt,
  topics,
  deepLink,
  type Store,
} from "../../contracts/src/index.ts";
export async function groupNotifications(
  db: Store,
  event: string,
  token: string,
  base: string,
  send = fetch,
) {
  const select =
    "SELECT d.retry_key,b.g,b.id,json_extract(o.event,'$.eventType') topic FROM line_group_deliveries d JOIN outbox o ON o.id=d.event JOIN line_group_bindings b ON b.id=d.binding AND b.w=o.w JOIN line_group_policies p ON p.binding=b.id WHERE d.event=? AND d.status='PENDING' AND b.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM line_group_departures x WHERE x.g=b.g AND x.last_leave>=b.approved_at) AND EXISTS(SELECT 1 FROM json_each(p.topics) WHERE value=json_extract(o.event,'$.eventType'))";
  const candidates = await db.all<{ id: string }>(stmt(select, event));
  for (const c of candidates) {
    const row = await db.one<{
      retry_key: string;
      g: string;
      id: string;
      topic: string;
    }>(stmt(select + " AND b.id=?", event, c.id));
    if (!row || !Object.hasOwn(topics, row.topic)) continue;
    const link = deepLink(base, topics[row.topic], row.id, event);
    const message = {
      type: "flex",
      altText: "共同拠点からのお知らせ",
      contents: {
        type: "bubble",
        body: {
          type: "box",
          layout: "vertical",
          contents: [
            {
              type: "button",
              action: { type: "uri", label: "更新を確認", uri: link },
            },
          ],
        },
      },
    };
    const r = await send("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        "x-line-retry-key": row.retry_key,
      },
      body: JSON.stringify({ to: row.g, messages: [message] }),
    });
    if (
      !r.ok &&
      !(r.status === 409 && r.headers.has("x-line-accepted-request-id"))
    )
      throw Error("GROUP_DELIVERY_FAILED");
    await db.commit([
      stmt(
        "UPDATE line_group_deliveries SET status='SENT' WHERE event=? AND binding=?",
        event,
        c.id,
      ),
    ]);
  }
}
