import type { PortalPort } from "../../../packages/portal/src/index.ts";
import { deepLink } from "../../../packages/contracts/src/index.ts";
import {
  requireThat,
  string,
} from "../../../packages/shared-kernel/src/index.ts";

interface Event {
  webhookEventId: string;
  type: string;
  timestamp: number;
  mode?: string;
  replyToken?: string;
  source?: { type: string; groupId?: string; userId?: string };
  postback?: { data?: string };
  message?: { type: string; text?: string };
}
export interface BotConfig {
  secret: string;
  accessToken: string;
  liff: string;
  destination: string;
}
export async function controller(
  raw: ArrayBuffer,
  sig: string | null,
  c: BotConfig,
  port: PortalPort,
  verify: (b: ArrayBuffer, s: string | null, k: string) => Promise<void>,
  correlation: string,
  send = fetch,
) {
  await verify(raw, sig, c.secret);
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    requireThat(false);
  }
  requireThat(Array.isArray(body?.events) && body.events.length <= 100);
  if (!body.events.length) return;
  requireThat(
    c.destination && body.destination === c.destination,
    "PERMISSION_DENIED",
  );
  for (const e of body.events as Event[]) {
    requireThat(e && typeof e === "object");
    const id = string(e.webhookEventId),
      group = e.source?.groupId,
      user = e.source?.userId;
    if (
      !group ||
      e.source?.type !== "group" ||
      e.mode === "standby" ||
      !Number.isFinite(e.timestamp)
    )
      continue;
    if (e.type === "leave") {
      await port.departed(group, e.timestamp, id, correlation);
      continue;
    }
    if (e.type === "memberLeft") {
      const people =
        (e as Event & { left?: { members?: Array<{ userId?: string }> } }).left
          ?.members ?? [];
      await port.memberLeft(
        group,
        people.flatMap((p) => (p.userId ? [p.userId] : [])),
        e.timestamp,
      );
      continue;
    }
    const greeting = e.type === "join";
    if (
      !greeting &&
      !(
        e.type === "message" &&
        e.message?.type === "text" &&
        e.message.text === "会計"
      )
    )
      continue;
    if (
      !e.replyToken ||
      !(await port.claim(id, group, user ?? "", correlation))
    )
      continue;
    const entry = await port.entry(group, e.timestamp, greeting);
    if (!entry || !c.accessToken) {
      await port.finish(id, "DENIED");
      continue;
    }
    const url = new URL(deepLink(c.liff, "dashboard"));
    url.search = "";
    url.searchParams.set("entry", entry.entry);
    const message = {
      type: "text",
      text: "このグループで共同会計を利用できます。いつでも「会計」と送ると、この案内を表示できます。",
      quickReply: {
        items: [
          {
            type: "action",
            action: { type: "uri", label: "会計を開く", uri: url.href },
          },
        ],
      },
    };
    const response = await send("https://api.line.me/v2/bot/message/reply", {
      method: "POST",
      headers: {
        authorization: "Bearer " + c.accessToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ replyToken: e.replyToken, messages: [message] }),
    });
    await port.finish(id, response.ok ? "REPLIED" : "REPLY_FAILED");
  }
}
