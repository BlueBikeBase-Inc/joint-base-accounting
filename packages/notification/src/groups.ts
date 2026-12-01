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
    "SELECT d.retry_key,b.g,b.id,json_extract(o.event,'$.eventType') topic FROM line_group_deliveries d JOIN outbox o ON o.id=d.event JOIN line_group_bindings b ON b.id=d.binding AND b.w=o.w JOIN line_group_policies p ON p.binding=b.id WHERE EXISTS(SELECT 1 FROM workspace_directory wd WHERE wd.id=o.w AND wd.enabled=1) AND d.event=? AND d.status='PENDING' AND b.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM line_group_departures x WHERE x.g=b.g AND x.last_leave>=b.approved_at) AND EXISTS(SELECT 1 FROM json_each(p.topics) WHERE value=json_extract(o.event,'$.eventType'))";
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
    const title: Record<string, string> = {
      "transfer.submitted": "資金移動の申請",
      "transfer.rejected": "資金移動の否決",
      "transfer.approved": "資金移動の承認",
      "transfer.executed": "資金移動の記帳完了",
      "transfer.cancelled": "資金移動の取消",
      "purchase.submitted": "購入申請",
      "purchase.approved": "購入承認",
      "purchase.cancelled": "購入取消",
      "purchase.completed": "購入確定",
      "purchase.rejected": "購入申請否決",
      "journal.posted": "売上登録",
      "journal.reversed": "会計訂正",
      "account.reconciled": "残高照合",
      "member.joined": "参加申請",
      "member.approve": "会員承認",
    };
    const message = {
      type: "flex",
      altText: title[row.topic],
      contents: {
        type: "bubble",
        body: {
          type: "box",
          layout: "vertical",
          contents: [
            {
              type: "text",
              wrap: true,
              text: row.topic.endsWith(".submitted")
                ? "新しい" +
                  title[row.topic] +
                  "があります。内容を確認して、賛同・反対の回答をお願いします。"
                : title[row.topic],
            },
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
