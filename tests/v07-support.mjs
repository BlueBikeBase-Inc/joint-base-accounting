import { fixture } from "./support.mjs";
import { handle } from "../apps/api/src/index.ts";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { testEnv } from "./line-fixture.mjs";
export async function setup(t) {
  const f = await fixture(),
    env = { ...testEnv },
    base = "https://account.test",
    replies = [],
    users = new Set(["A/ann", "A/bob", "A/reader", "B/ann"]);
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    f.raw.close();
  });
  globalThis.fetch = async (url, opts) => {
    const [, , , , g, op, user] = new URL(url).pathname.split("/");
    if (op === "member")
      return users.has(g + "/" + user)
        ? Response.json({ userId: user })
        : new Response(null, { status: 404 });
    if (op === "summary")
      return Response.json({ groupId: g, groupName: "共同活動 " + g });
    if (String(url).endsWith("/reply")) {
      replies.push(JSON.parse(opts.body).messages[0]);
      return new Response();
    }
    throw Error("unexpected external request");
  };
  async function hook(type, g = "A", text = "", id = crypto.randomUUID()) {
    const body = JSON.stringify({
      destination: "bot",
      events: [
        {
          type,
          timestamp: Date.now(),
          webhookEventId: id,
          source: { type: "group", groupId: g, userId: "ann" },
          replyToken: "mock",
          message: { type: "text", text },
        },
      ],
    });
    const r = await handle(
      new Request(base + "/api/webhooks/line", {
        method: "POST",
        headers: {
          "x-line-signature": createHmac("sha256", "secret")
            .update(body)
            .digest("base64"),
        },
        body,
      }),
      env,
      f.db,
    );
    assert.equal(r.status, 200);
  }
  await hook("join");
  const entry = new URL(
    replies[0].quickReply.items[0].action.uri,
  ).searchParams.get("entry");
  async function api(
    path,
    b,
    token = "aa",
    w = "",
    e = entry,
    key = crypto.randomUUID(),
  ) {
    const r = await handle(
      new Request(base + "/api/" + path, {
        method: b ? "POST" : "GET",
        headers: {
          origin: base,
          cookie: "__Host-session=" + token,
          "Content-type": "application/json",
          "X-Group-Entry": e,
          "X-Workspace-Id": w,
          "Idempotency-Key": key,
        },
        body: b ? JSON.stringify(b) : undefined,
      }),
      env,
      f.db,
    );
    return { status: r.status, data: await r.json() };
  }
  async function create(name, token = "aa", extra = {}) {
    const r = await api(
      "group/accounts",
      { name, kind: "REGULAR", publish: true, ...extra },
      token,
    );
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.data.workspace;
  }
  const binding = (w) =>
    f.scalar("select id from line_group_bindings where w=?", w);
  const fund = (w) =>
    f.scalar(
      "select id from accounts where w=? and kind='FUND' order by rowid limit 1",
      w,
    );
  const seed = async (w, n, token = "aa") => {
    assert.equal(
      (
        await api(
          "incomes",
          {
            amount: n,
            paymentAccountId: fund(w),
            incomeAccountId: f.scalar(
              "select id from accounts where w=? and kind='INCOME'",
              w,
            ),
            description: "会費",
            category: "会費",
            occurredAt: new Date().toISOString(),
          },
          token,
          w,
        )
      ).status,
      200,
    );
  };
  const proposal = (w, d, extra = {}) => ({
    binding: binding(d),
    fund: fund(w),
    entity: "共同活動組合",
    classification: "INTERNAL",
    sameEntity: true,
    principal: 10,
    surplus: 35,
    note: "イベント精算",
    ...extra,
  });
  return {
    ...f,
    env,
    base,
    users,
    replies,
    hook,
    entry,
    api,
    create,
    binding,
    fund,
    seed,
    proposal,
  };
}
