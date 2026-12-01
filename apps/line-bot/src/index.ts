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
    const greeting = e.type === "join";
    if (
      !greeting &&
      e.type !== "postback" &&
      (e.type !== "message" || e.message?.type !== "text")
    )
      continue;
    const selection =
      e.type === "postback"
        ? /^select:([a-zA-Z0-9-]{1,80}):(.+)$/.exec(e.postback?.data ?? "")
        : null;
    const input = selection?.[2] ?? e.message?.text;
    const cmd = parse(input);
    const code = /^会計連携 ([0-9a-f]{32})$/.exec(input ?? "")?.[1];
    const proof = /^会計確認 ([0-9a-f]{32})$/.exec(input ?? "")?.[1];
    if (
      (!cmd && !code && !proof && !greeting) ||
      !(await port.claim(id, group, user ?? "", correlation))
    )
      continue;
    try {
      if ((!user && !greeting) || !e.replyToken) {
        await port.finish(id, "DENIED");
        continue;
      }
      const principal = {
        group,
        subject: user ?? "",
        binding: selection?.[1],
        event: id,
        timestamp: e.timestamp,
      };
      const help = cmd === registry.get("/help");
      let message;
      const welcome = async (first: boolean, unbound = false) => {
        const route = await port.entry(group, e.timestamp, first);
        if (!route) return;
        const items = [
          ["create", "新しい会計を作る"],
          ["join", "既存の会計に参加する"],
          ["help", "使い方を見る"],
        ].map(([mode, label]) => {
          const url = new URL(deepLink(c.liff, "dashboard"));
          url.searchParams.delete("screen");
          url.searchParams.set("entry", route.entry);
          url.searchParams.set("action", mode);
          return {
            type: "action",
            action: { type: "uri", label, uri: url.href },
          };
        });
        return {
          type: "text",
          text: unbound
            ? "このグループはまだ会計拠点と連携されていません。会計を作るか、使い方をご覧ください。"
            : "共同拠点会計へようこそ。会計を作る・参加する・使い方を見るから選んでください。",
          quickReply: { items },
        };
      };
      if (greeting) message = await welcome(true);
      else if (proof) {
        if (await port.prove(principal, proof))
          message = {
            type: "text",
            text: "本人確認を受け付けました。元の画面で手続きを続けてください。",
          };
      } else if (code) {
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
        const accounts = await port.choices(group);
        if (!selection && accounts.length > 1) {
          const guide = await welcome(false);
          if (guide)
            message = {
              ...guide,
              text: "対象の会計を選んでください。",
              quickReply: {
                items: [
                  ...accounts.slice(0, 10).map((a, i) => ({
                    type: "action",
                    action: {
                      type: "postback",
                      label: (a.name ?? "会計 " + (i + 1)).slice(0, 20),
                      data:
                        "select:" +
                        a.id +
                        ":" +
                        (input === "会計メニュー" ? "/help" : input),
                    },
                  })),
                  ...guide.quickReply.items,
                ],
              },
            };
        } else if (result)
          message = present(
            cmd.label,
            deepLink(c.liff, cmd.screen, result.binding),
            cmd.query,
            result.data,
            help,
            (screen) => deepLink(c.liff, screen, result.binding),
            accounts.length > 1 ? result.binding : undefined,
          );
        else if (help && (await port.unbound(group)))
          message = await welcome(false, true);
        else if (help && !selection) message = await welcome(false);
        if (result && help && message && "quickReply" in message) {
          const guide = await welcome(false);
          if (guide)
            message = {
              ...message,
              quickReply: {
                items: [...message.quickReply.items, ...guide.quickReply.items],
              },
            };
        }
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
