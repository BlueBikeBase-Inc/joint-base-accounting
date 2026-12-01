import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { createHmac } from "node:crypto";
import { digest } from "../packages/shared-kernel/src/index.ts";
test("Workers ローカル D1/R2: HTTP申請・予約・購入・再送・条件失敗時のrollback", async (t) => {
  const bundle = await build({
    entryPoints: ["apps/api/src/index.ts"],
    bundle: true,
    format: "esm",
    write: false,
  });
  const outbound = [];
  let redirectProfile = false;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      outboundService(request) {
        const url = new URL(request.url);
        outbound.push(url.href);
        assert.equal(url.origin, "https://api.line.me");
        assert.equal(request.method, "GET");
        assert.equal(request.headers.get("authorization"), "Bearer mock");
        if (url.pathname === "/v2/bot/group/group/summary")
          return Response.json({
            groupId: "group",
            groupName: "検証用グループ",
          });
        assert.match(
          url.pathname,
          /^\/v2\/bot\/group\/group\/member\/(ann|bob)$/,
        );
        return redirectProfile
          ? Response.redirect("https://redirect.invalid/private", 302)
          : Response.json({ userId: url.pathname.split("/").at(-1) });
      },

      bindings: {
        LINE_ACCESS_TOKEN: "mock",
        LINE_LIFF_URL: "https://miniapp.line.me/test",
        LINE_CHANNEL_SECRET: "mock-secret",
        LINE_BOT_DESTINATION: "mock-bot",
        LINE_CHANNEL_ID: "line",
        LINE_SAME_PROVIDER_LOGIN_CHANNEL: "line",
      },
      script: bundle.outputFiles[0].text,
      compatibilityDate: "2025-11-01",
      d1Databases: ["DB"],
      r2Buckets: ["FILES"],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const schema = [
    "0001.sql",
    "0002_line_portal.sql",
    "0003_transfers.sql",
    "0004_workspaces.sql",
    "0005_group_entry.sql",
    "0006_user_accounts.sql",
  ]
    .map((f) => readFileSync("migrations/" + f, "utf8"))
    .join("\n")
    .trim()
    .replace(/^--.*$/gm, "")
    .split(/;[ \t]*\n(?=(?:\s*\n)*(?:CREATE |DROP |INSERT ))/);
  await db.batch(schema.map((s) => db.prepare(s)));
  const payload = JSON.stringify({
    destination: "mock-bot",
    events: [
      {
        type: "message",
        webhookEventId: "d1-hook",
        timestamp: Date.now(),
        source: { type: "group", groupId: "unbound", userId: "missing" },
        message: { type: "text", text: "/残高" },
        replyToken: "test",
      },
    ],
  });
  const signature = createHmac("sha256", "mock-secret")
    .update(payload)
    .digest("base64");
  const webhook = (body) =>
    mf.dispatchFetch("https://app.test/api/webhooks/line", {
      method: "POST",
      headers: { "x-line-signature": signature },
      body,
    });
  assert.equal((await webhook(payload + " ")).status, 403);
  assert.equal((await webhook(payload)).status, 200);
  assert.equal((await webhook(payload)).status, 200);
  assert.equal(
    (
      await db
        .prepare(
          "SELECT count(*) n FROM line_webhook_events WHERE outcome='DENIED'",
        )
        .first()
    ).n,
    0,
  );
  const p = {
    version: 1,
    eligible: ["bob"],
    required: 1,
    self: false,
    cancel: ["ann"],
    complete: ["ann"],
    fund: "cash",
    expense: "expense",
    evidenceRequired: true,
    reserveMode: "DIRECT_ONLY",
    noVote: "RECORD_ONLY",
  };
  await db
    .prepare("INSERT INTO workspaces VALUES(?,?,?)")
    .bind("N", "北", JSON.stringify(p))
    .run();
  for (const [m, token] of [
    ["ann", "aa"],
    ["bob", "bb"],
  ]) {
    await db.batch([
      db.prepare("INSERT INTO users VALUES(?,'line',?)").bind(m, m),
      db
        .prepare("INSERT INTO members VALUES('N',?,?,'OPERATOR','ACTIVE',1)")
        .bind(m, m),
      db
        .prepare("INSERT INTO sessions VALUES(?,?,unixepoch()+600,NULL)")
        .bind(await digest(token), m),
    ]);
  }
  for (const [id, kind] of [
    ["cash", "FUND"],
    ["sales", "INCOME"],
    ["expense", "EXPENSE"],
  ])
    await db
      .prepare("INSERT INTO accounts VALUES('N',?,?,?,1)")
      .bind(id, id, kind)
      .run();
  await db.batch([
    db.prepare(
      "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES('binding','group','N','ann',1)",
    ),
    db.prepare("INSERT INTO line_group_policies(binding) VALUES('binding')"),
    db.prepare("UPDATE group_entries SET entry='entry' WHERE g='group'"),
    ...["ann", "bob"].flatMap((m) =>
      [
        "income",
        "submit",
        "vote",
        "complete",
        "cancel",
        "overview",
        "upload",
        "transfer-vote",
        "history",
      ].map((op) =>
        db.prepare("INSERT INTO member_operations VALUES('N',?,?)").bind(m, op),
      ),
    ),
  ]);
  const send = async (path, body, token = "aa", key = crypto.randomUUID()) => {
    const r = await mf.dispatchFetch("https://app.test/api/" + path, {
      method: body == null ? "GET" : "POST",
      headers: {
        "X-Workspace-Id": "N",
        "X-Group-Entry": "entry",
        origin: "https://app.test",
        cookie: "__Host-session=" + token,
        "Idempotency-Key": key,
        "content-type": "application/json",
      },
      body:
        body == null
          ? undefined
          : body instanceof Uint8Array
            ? body
            : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  const home = await send("me");
  assert.equal(home.status, 200);
  assert.equal(home.data.name, "検証用グループ");
  assert.deepEqual(outbound, [
    "https://api.line.me/v2/bot/group/group/member/ann",
    "https://api.line.me/v2/bot/group/group/summary",
  ]);
  outbound.length = 0;
  redirectProfile = true;
  assert.equal((await send("me")).status, 403);
  assert.deepEqual(outbound, [
    "https://api.line.me/v2/bot/group/group/member/ann",
  ]);
  redirectProfile = false;
  const occurredAt = "2026-01-01T00:00:00Z";
  assert.equal(
    (
      await send("incomes", {
        description: "会費",
        category: "会費",
        amount: 100,
        paymentAccountId: "cash",
        incomeAccountId: "sales",
        occurredAt,
      })
    ).status,
    200,
  );
  const {
    data: { id },
  } = await send("purchases", {
    item: "紙",
    quantity: 1,
    store: "店",
    purpose: "記録",
    estimate: 80,
  });
  assert.equal(
    (
      await send(
        "purchases/" + id + "/vote",
        { decision: "YES", expectedVersion: 1 },
        "bb",
      )
    ).status,
    200,
  );
  const b = {
      actualAmount: 60,
      occurredAt,
      evidenceIds: [],
      paymentAccountId: "cash",
      expectedVersion: 2,
    },
    path = "purchases/" + id + "/complete";
  assert.equal((await send(path, b)).status, 422);
  assert.equal((await send("dashboard")).data[0].reserved, 80);
  const file = await send(
    "evidence",
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
  );
  assert.equal(file.status, 200);
  b.evidenceIds = [file.data.id];
  const outcomes = await Promise.all([
    send(path, b, "aa", "same"),
    send(path, b, "aa", "same"),
  ]);
  assert.deepEqual(outcomes[0], outcomes[1]);
  assert.equal(outcomes[0].status, 200);
  assert.equal((await send("dashboard")).data[0].available, 40);
  const proposals = await Promise.all(
    [25, 30].map((estimate) =>
      send("purchases", {
        item: "追加",
        quantity: 1,
        store: "店",
        purpose: "作業",
        estimate,
      }),
    ),
  );
  const votes = await Promise.all(
    proposals.map((p) =>
      send(
        "purchases/" + p.data.id + "/vote",
        { decision: "YES", expectedVersion: 1 },
        "bb",
      ),
    ),
  );
  assert.ok(
    votes.every((r) => r.status === 200),
    JSON.stringify(votes),
  );
  const approved = await db
    .prepare("select id from purchases where status='APPROVED'")
    .all();
  assert.equal(approved.results.length, 1);
  const path2 = "purchases/" + approved.results[0].id + "/";
  const competing = await Promise.all([
    send(path2 + "cancel", { expectedVersion: 2, reason: "INPUT_ERROR" }),
    send(path2 + "complete", { ...b, actualAmount: 20 }),
  ]);
  assert.deepEqual(competing.map((r) => r.status).sort(), [200, 409]);
  await db.batch([
    db.prepare("INSERT INTO accounts VALUES('N','bank','預金','FUND',1)"),
    db.prepare("UPDATE members SET role='OWNER' WHERE w='N' AND id='ann'"),
  ]);
  const rules = await send("transfer-rules", {
    src: "cash",
    expectedVersion: 0,
    policy: {
      eligible: ["bob"],
      required: 1,
      self: false,
      noVote: "RECORD_ONLY",
      cancel: ["ann"],
      execute: ["ann"],
      evidenceRequired: true,
    },
  });
  assert.equal(rules.status, 200);
  const transfer = await send("transfers", {
    src: "cash",
    dst: "bank",
    amount: 10,
    planned: "2026-01-03",
    purpose: "移動",
  });
  const endpoint = "transfers/" + transfer.data.id + "/";
  assert.equal(
    (
      await send(
        endpoint + "vote",
        { decision: "YES", expectedVersion: 1 },
        "bb",
      )
    ).status,
    200,
  );
  const execution = {
    actualAmount: 10,
    occurredAt,
    expectedVersion: 2,
    evidenceIds: [],
  };
  assert.equal((await send(endpoint + "execute", execution)).status, 422);
  assert.equal(
    (await send("transfers/" + transfer.data.id)).data.status,
    "APPROVED",
  );
  execution.evidenceIds = [file.data.id];
  const posted = await Promise.all([
    send(endpoint + "execute", execution, "aa", "once"),
    send(endpoint + "execute", execution, "aa", "once"),
  ]);
  assert.deepEqual(
    posted.map((r) => r.status),
    [200, 200],
  );
  assert.deepEqual(
    (await send("history/calendar?month=2026-01&kind=TRANSFER")).data,
    [{ day: "2026-01-01", count: 1, income: 0, expense: 0, net: 0, sales: 0 }],
  );
  await db.prepare("insert into platform_admins values('ann')").run();
  assert.equal(
    (await send("platform/workspaces", { name: "対象外" })).status,
    404,
  );
  await db
    .prepare("INSERT INTO workspace_settings VALUES('N','LIVE',0,1,NULL)")
    .run();
  assert.equal((await send("dashboard")).status, 403);
});
