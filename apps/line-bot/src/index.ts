import type { PortalPort } from "../../../packages/portal/src/index.ts";
import { deepLink } from "../../../packages/contracts/src/index.ts";
import {
  requireThat,
  string,
} from "../../../packages/shared-kernel/src/index.ts";
import { parse, registry } from "./registry.ts";
import { present } from "./presenter.ts";
interface Event {
  webhookEventId: string;
  type: string;
  timestamp: number;
  mode?: string;
  replyToken?: string;
  source?: { type: string; groupId?: string; userId?: string };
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
    if (e.type !== "message" || e.message?.type !== "text") continue;
    const cmd = parse(e.message.text);
    const code = /^会計連携 ([0-9a-f]{32})$/.exec(e.message.text ?? "")?.[1];
    if (
      (!cmd && !code) ||
      !(await port.claim(id, group, user ?? "", correlation))
    )
      continue;
    try {
      if (!user || !e.replyToken) {
        await port.finish(id, "DENIED");
        continue;
      }
      const principal = {
        group,
        subject: user,
        event: id,
        timestamp: e.timestamp,
      };
      const help = cmd === registry.get("/help");
      let message;
      if (code) {
        if (!(await port.receive(principal, code, correlation))) {
          await port.finish(id, "DENIED");
          continue;
        }
        message = {
          type: "text",
          text: "受付しました。発行した方は会計画面で対象グループを確認してください。",
        };
      } else if (cmd) {
        const result = await port.read(principal, cmd.query, correlation);
        if (result)
          message = present(
            cmd.label,
            deepLink(c.liff, cmd.screen, result.binding),
            cmd.query,
            result.data,
            help,
            (screen) => deepLink(c.liff, screen, result.binding),
          );
        else if (help && (await port.unbound(group)))
          message = {
            type: "text",
            text: "このグループはまだ会計拠点と連携されていません。管理者に初期設定を依頼してください。",
          };
      }
      if (!message || !c.accessToken) {
        await port.finish(id, "DENIED");
        continue;
      }
      const response = await send("https://api.line.me/v2/bot/message/reply", {
        method: "POST",
        headers: {
          authorization: "Bearer " + c.accessToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ replyToken: e.replyToken, messages: [message] }),
      });
      await port.finish(id, response.ok ? "REPLIED" : "REPLY_FAILED");
    } catch (e) {
      await port.finish(id, "FAILED");
      throw e;
    }
  }
}
