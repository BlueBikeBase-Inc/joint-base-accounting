import {
  recoverWorkspace,
  recoverChoices,
  createAccount,
  applyToAccount,
  groupHome,
} from "../../../packages/group-admin/src/index.ts";
import { controller } from "../../line-bot/src/index.ts";
import { portal } from "../../../packages/portal/src/index.ts";
import { errorMapping } from "../../../packages/contracts/src/index.ts";
import {
  summary,
  historyQuery,
  jstMonth,
} from "../../../packages/queries/src/index.ts";
import {
  d1,
  type Database,
} from "../../../packages/infrastructure/src/index.ts";
import {
  actor,
  login,
  assertLineMember,
  verifyGroup,
  workspaceGate,
  groupGate,
  within,
  commandPermission,
  readPermission,
  authorize,
  readGate,
  verifySignature,
} from "../../../packages/identity/src/index.ts";
import {
  stmt,
  guard,
  statuses,
  type Actor,
  type Store,
} from "../../../packages/contracts/src/index.ts";
import {
  digest,
  Problem,
  requireThat,
  string,
} from "../../../packages/shared-kernel/src/index.ts";
import {
  exchange,
  lifecycle,
  execute,
  download,
  upload,
} from "../../../packages/workflows/src/index.ts";
import type { Bucket } from "../../../packages/evidence/src/index.ts";
type Env = {
  DB: Database;
  FILES: Bucket;
  LINE_CHANNEL_ID: string;
  LINE_CHANNEL_SECRET: string;
  LINE_ACCESS_TOKEN: string;
  LINE_LIFF_URL: string;
  LINE_BOT_DESTINATION: string;
  LINE_SAME_PROVIDER_LOGIN_CHANNEL?: string;
  EVIDENCE_MAX_BYTES?: string;
  EVIDENCE_MAX_FILES?: string;
  EVIDENCE_HOURLY?: string;
  FILE_SCANNER?: { fetch(r: Request): Promise<Response> };
  RATE_LIMITER?: {
    limit(input: { key: string }): Promise<{ success: boolean }>;
  };
};
function configuredLimit(value: string | undefined, fallback: number) {
  const n = Number(value ?? fallback);
  requireThat(Number.isSafeInteger(n) && n >= 0, "POLICY_UNCONFIGURED");
  return n;
}
function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Response.json(value, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}
async function bytes(r: Request, limit: number) {
  const reader = r.body?.getReader();
  requireThat(reader);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Problem("INVALID_INPUT");
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(size);
  let pos = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, pos);
    pos += chunk.length;
  }
  return buffer.buffer;
}
async function body(r: Request): Promise<Record<string, unknown>> {
  requireThat(
    r.headers.get("content-type")?.split(";")[0] === "application/json",
  );
  let v;
  try {
    v = JSON.parse(new TextDecoder().decode(await bytes(r, 65536)));
  } catch {
    throw new Problem("INVALID_INPUT");
  }
  requireThat(v && typeof v === "object" && !Array.isArray(v));
  return v;
}
function token(r: Request) {
  const m = r.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)__Host-session=([a-f0-9-]+)/);
  requireThat(m, "AUTHENTICATION_REQUIRED");
  return m[1];
}
async function user(db: Store, r: Request) {
  const hash = await digest(token(r));
  const u = await db.one<{ user: string }>(
    stmt(
      "SELECT user FROM sessions WHERE hash=? AND expires>unixepoch() AND revoked IS NULL",
      hash,
    ),
  );
  requireThat(u, "AUTHENTICATION_REQUIRED");
  return { id: u.user, hash };
}
async function query(
  db: Store,
  a: Actor,
  path: string,
  url: URL,
  correlationId: string,
) {
  if (["viewer/balance", "viewer/monthly", "viewer/recent"].includes(path)) {
    return json(
      await summary(
        db,
        { ...a, gate: { sql: "1", args: [] }, correlationId },
        path.slice(7) as "balance" | "monthly" | "recent",
        jstMonth(),
      ),
    );
  }
  const owner = [
    "line-groups",
    "transfer-rules",
    "audit-logs",
    "members",
    "policy",
  ].includes(path);
  await db.commit([authorize(a, owner)]);
  const gate = readGate(a, owner);
  const summaryRoute =
    path === "reports/totals"
      ? "monthly"
      : path === "dashboard"
        ? "balance"
        : path.startsWith("summary/")
          ? path.slice(8)
          : "";
  if (["balance", "monthly", "recent", "pending"].includes(summaryRoute))
    return json(
      await summary(
        db,
        { ...a, gate, correlationId },
        summaryRoute as import("../../../packages/contracts/src/index.ts").SummaryKind,
        url.searchParams.get("month") ?? jstMonth(),
      ),
    );
  const limit = Number(url.searchParams.get("limit") ?? 50),
    offset = Number(url.searchParams.get("offset") ?? 0);
  requireThat(
    Number.isSafeInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      Number.isSafeInteger(offset) &&
      offset >= 0,
  );
  if (path === "reports/movements") {
    const month = url.searchParams.get("month") ?? jstMonth();
    requireThat(/^\d{4}-(0[1-9]|1[0-2])$/.test(month));
    return json(
      await db.all(
        stmt(
          "SELECT note,counterparty,direction,principal,surplus,amount,occurred FROM settlement_movements WHERE w=? AND strftime('%Y-%m',occurred,'+9 hours')=? ORDER BY occurred DESC",
          a.workspace,
          month,
        ),
      ),
    );
  }
  if (path === "history/calendar" || path === "history/day")
    return json(
      await historyQuery(
        db,
        { ...a, gate, correlationId },
        url.searchParams,
        path === "history/calendar",
        limit,
        offset,
      ),
    );
  if (path === "transfer-rules")
    return json(
      await db.all(
        stmt(
          "SELECT fund,version,policy FROM transfer_rules WHERE w=? AND " +
            gate.sql,
          a.workspace,
          ...gate.args,
        ),
      ),
    );
  if (path === "transfers" || path.startsWith("transfers/")) {
    const sql =
      "SELECT t.*,(SELECT json_group_array(json_object('decision',decision,'at',at)) FROM (SELECT decision,at FROM transfer_votes WHERE w=t.w AND t=t.id ORDER BY at)) votes,(SELECT occurred FROM entries WHERE w=t.w AND id=t.entry) entryTime,(SELECT actor FROM entries WHERE w=t.w AND id=t.entry) executor,(SELECT date(occurred,'+9 hours') FROM entries WHERE w=t.w AND id=t.entry) entryDay,src.name srcName,dst.name dstName,(SELECT count(*) FROM transfer_votes v WHERE v.w=t.w AND v.t=t.id AND decision='YES') yesCount,(SELECT count(*) FROM transfer_votes v WHERE v.w=t.w AND v.t=t.id AND decision='NO') noCount,EXISTS(SELECT 1 FROM transfer_votes v WHERE v.w=t.w AND v.t=t.id AND v.m=?) voted FROM transfers t JOIN accounts src ON src.w=t.w AND src.id=t.src JOIN accounts dst ON dst.w=t.w AND dst.id=t.dst WHERE t.w=? AND " +
      gate.sql;
    const args = [a.member, a.workspace, ...gate.args];
    if (path === "transfers")
      return json(
        await db.all(
          stmt(
            sql + " ORDER BY t.created DESC,t.id DESC LIMIT ? OFFSET ?",
            ...args,
            limit,
            offset,
          ),
        ),
      );
    const row = await db.one(
      stmt(sql + " AND t.id=?", ...args, path.slice(10)),
    );
    requireThat(row, "RESOURCE_NOT_FOUND");
    return json(row);
  }
  const purchaseSelect =
    "SELECT p.*,EXISTS(SELECT 1 FROM eligible v WHERE v.w=p.w AND v.p=p.id AND v.m=?) AND NOT EXISTS(SELECT 1 FROM votes v WHERE v.w=p.w AND v.p=p.id AND v.m=?) canVote FROM purchase_overview p WHERE p.w=?";
  const txSelect =
    "SELECT e.*, (SELECT sum(amount) FROM lines l WHERE l.w=e.w AND l.e=e.id AND l.side='DEBIT') amount,coalesce((SELECT json_extract(a.detail,'$.description') FROM audit a WHERE a.w=e.w AND a.target=e.id AND a.action='journal.posted' LIMIT 1),(SELECT item FROM purchases p WHERE p.w=e.w AND p.id=e.ref AND e.source='PURCHASE'),'') description, e.source IN ('INCOME','TRANSFER') AND NOT EXISTS(SELECT 1 FROM entries x WHERE x.w=e.w AND x.reversal=e.id) AND EXISTS(SELECT 1 FROM workspaces ws,json_each(ws.policy,'$.reversalMembers') rm WHERE ws.id=e.w AND rm.value=?) canReverse FROM entries e WHERE e.w=? AND e.status='POSTED'";
  const tables: Record<string, string> = {
    accounts:
      "SELECT w,id,name,kind,EXISTS(SELECT 1 FROM transfer_rules r WHERE r.w=accounts.w AND r.fund=accounts.id) transferConfigured FROM accounts WHERE active=1 AND w=?",
    "income/accounts":
      "SELECT id,kind,name FROM accounts WHERE active=1 AND w=? AND kind IN ('FUND','INCOME')",
    "history/accounts": "SELECT id,name FROM accounts WHERE w=?",
    advances:
      "SELECT d.w,d.e,d.member,d.amount,d.fund,EXISTS(SELECT 1 FROM json_each(p.policy,'$.advance.settlers') WHERE value=?) canSettle FROM advances d JOIN entries e ON e.w=d.w AND e.id=d.e JOIN purchases p ON p.w=e.w AND p.id=e.ref WHERE d.settled IS NULL AND d.w=?",
    members:
      "SELECT w,id,CASE WHEN role='OWNER' THEN 'OWNER' ELSE 'MEMBER' END role,(SELECT json_group_array(operation) FROM member_operations p WHERE p.w=members.w AND p.m=members.id) grants,status,version,coalesce((SELECT name FROM member_profiles WHERE user=members.user),'会員 · '||substr(id,1,8)) label FROM members WHERE w=?",
    purchases: purchaseSelect,
    transactions: txSelect,
    "audit-logs": "SELECT * FROM audit WHERE w=?",
  };
  if (path === "line-groups")
    return json(
      await db.all(
        stmt(
          "SELECT b.id,b.g,coalesce((SELECT visible FROM onboarding_names WHERE binding=b.id),0) publishName,(SELECT name FROM group_names WHERE binding=b.id) name,b.version,b.approved_by,b.approved_at,b.ended_at,b.ended_by,p.scopes,p.topics,EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=b.g AND d.last_leave>=b.approved_at) departed FROM line_group_bindings b JOIN line_group_policies p ON p.binding=b.id WHERE b.w=? AND " +
            gate.sql +
            " ORDER BY b.approved_at DESC",
          a.workspace,
          ...gate.args,
        ),
      ),
    );
  if (path === "policy")
    return json(
      await db.one(
        stmt(
          "SELECT policy FROM workspaces WHERE id=? AND " + gate.sql,
          a.workspace,
          ...gate.args,
        ),
      ),
    );
  if (path === "reports/monthly" || path === "exports/transactions.csv") {
    const month = string(url.searchParams.get("month"));
    requireThat(/^\d{4}-(0[1-9]|1[0-2])$/.test(month));
    const sql =
      "SELECT e.id,e.occurred,l.n,l.account,(SELECT name FROM accounts WHERE w=l.w AND id=l.account) name,l.side,l.amount FROM entries e JOIN lines l ON l.w=e.w AND l.e=e.id WHERE e.w=? AND e.status='POSTED' AND strftime('%Y-%m',e.occurred,'+9 hours')=? AND " +
      gate.sql;
    if (path === "reports/monthly")
      return json(
        await db.all(
          stmt(
            "SELECT account,name,side,sum(amount) amount FROM (" +
              sql +
              ") GROUP BY account,side ORDER BY account,side",
            a.workspace,
            month,
            ...gate.args,
          ),
        ),
      );
    const rows = await db.all<Record<string, string | number>>(
      stmt(
        sql + " ORDER BY e.occurred,e.id,l.n LIMIT ? OFFSET ?",
        a.workspace,
        month,
        ...gate.args,
        limit,
        offset,
      ),
    );
    const cell = (v: unknown) =>
      '"' +
      String(v)
        .replace(/^[=+@\-\t\r]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    return new Response(
      [
        "id,occurred,line,account,side,amount",
        ...rows.map((r) =>
          [r.id, r.occurred, r.n, r.account, r.side, r.amount]
            .map(cell)
            .join(","),
        ),
      ].join("\r\n"),
      {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "cache-control": "no-store",
        },
      },
    );
  }
  if (path === "statements" || path === "evidence") {
    const sql =
      path === "statements"
        ? "SELECT s.* FROM statement_items s JOIN evidence f ON f.w=s.w AND f.id=s.file WHERE s.w=? AND f.actor=?"
        : "SELECT id,mime,size,created,coalesce((SELECT status FROM evidence_reviews r WHERE r.w=f.w AND r.file=f.id ORDER BY revision DESC LIMIT 1),'EVIDENCE_ATTACHED') verification FROM evidence f WHERE w=? AND actor=? AND status='FINAL'";
    return json(
      await db.all(
        stmt(
          sql + " AND " + gate.sql + " ORDER BY 1,2 LIMIT ? OFFSET ?",
          a.workspace,
          a.member,
          ...gate.args,
          limit,
          offset,
        ),
      ),
    );
  }
  if (path.startsWith("purchases/")) {
    const item = await db.one(
      stmt(
        purchaseSelect + " AND p.id=? AND " + gate.sql,
        a.member,
        a.member,
        a.workspace,
        path.slice("purchases/".length),
        ...gate.args,
      ),
    );
    requireThat(item, "RESOURCE_NOT_FOUND");
    return json(item);
  }
  requireThat(Object.hasOwn(tables, path), "RESOURCE_NOT_FOUND");
  return json(
    await db.all(
      stmt(
        tables[path] +
          " AND " +
          gate.sql +
          (path === "transactions"
            ? " ORDER BY e.occurred DESC,e.id DESC"
            : " ORDER BY 1,2") +
          " LIMIT ? OFFSET ?",
        ...(path === "purchases"
          ? [a.member, a.member]
          : ["transactions", "advances"].includes(path)
            ? [a.member]
            : []),
        a.workspace,
        ...gate.args,
        limit,
        offset,
      ),
    ),
  );
}
export async function handle(r: Request, env: Env, db = d1(env.DB)) {
  const requestId = crypto.randomUUID();
  try {
    if (env.RATE_LIMITER) {
      const rate = await env.RATE_LIMITER.limit({
        key: r.headers.get("CF-Connecting-IP") ?? "local",
      });
      if (!rate.success)
        return json(
          {
            error: {
              code: "RATE_LIMITED",
              message: "しばらくしてから再試行してください。",
              details: {},
              requestId,
            },
          },
          429,
        );
    }
    const url = new URL(r.url),
      path = url.pathname,
      post = r.method === "POST";
    requireThat(path.startsWith("/api/"), "RESOURCE_NOT_FOUND");
    if (post && path === "/api/webhooks/line") {
      await controller(
        await bytes(r, 1048576),
        r.headers.get("x-line-signature"),
        {
          secret: env.LINE_CHANNEL_SECRET,
          accessToken: env.LINE_ACCESS_TOKEN,
          liff: env.LINE_LIFF_URL,
          destination: env.LINE_BOT_DESTINATION,
        },
        portal(db),
        verifySignature,
        requestId,
      );
      return json({});
    }
    if (post)
      requireThat(r.headers.get("origin") === url.origin, "PERMISSION_DENIED");
    if (post && path === "/api/auth/line") {
      const b = await body(r),
        secret = await login(db, string(b.idToken), env.LINE_CHANNEL_ID);
      return json({ authenticated: true }, 200, {
        "set-cookie":
          "__Host-session=" +
          secret +
          "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800",
      });
    }
    const u = await user(db, r);
    const route = path.slice(5);
    if (
      !["GET", "POST"].includes(r.method) ||
      (!["me", "group/accounts", "group/join", "group/recover"].includes(
        route,
      ) &&
        !(post ? commandPermission(route) : readPermission(route)))
    )
      throw Error("RESOURCE_NOT_FOUND");
    const context = await verifyGroup(
      db,
      u,
      r.headers.get("X-Group-Entry"),
      env,
      requestId,
    );
    db = within(db, groupGate(context));
    if (!post && route === "me") {
      const home = await groupHome(db, context, env.LINE_ACCESS_TOKEN);
      console.info({
        event: "group_access",
        reason: "group_home_verified",
        requestId,
      });
      return json(home);
    }
    if (post && route === "group/accounts")
      return json(
        await createAccount(
          db,
          context,
          await body(r),
          string(r.headers.get("idempotency-key")),
        ),
      );
    if (route === "group/recover")
      return json(
        post
          ? await recoverWorkspace(
              db,
              context,
              string((await body(r)).workspace),
            )
          : await recoverChoices(db, context),
      );
    if (post && route === "group/join")
      return json(
        await applyToAccount(db, context, string((await body(r)).binding)),
      );
    const w = string(r.headers.get("X-Workspace-Id")),
      permission = post ? commandPermission(route) : readPermission(route);
    requireThat(permission, "RESOURCE_NOT_FOUND");
    const gate = workspaceGate(context, w, permission, post);
    await db.commit([guard(gate.sql, gate.args, "PERMISSION_DENIED")]);
    db = within(db, gate);
    const a = await actor(db, w, token(r));
    if (route === "settlements" || route.startsWith("settlements/"))
      return json(
        await exchange(
          db,
          a,
          context.g,
          route,
          post ? await body(r) : null,
          r.headers.get("idempotency-key") ?? "",
          async (subject, provider) => {
            requireThat(provider === env.LINE_CHANNEL_ID, "PERMISSION_DENIED");
            await assertLineMember(
              context.g,
              subject,
              env.LINE_ACCESS_TOKEN,
              requestId,
            );
          },
        ),
      );
    if (route === "lifecycle")
      return json(await lifecycle(db, a, post ? await body(r) : null));
    if (r.method === "GET" && route.startsWith("evidence/"))
      return await download(db, env.FILES, a, route.slice(9));
    if (r.method === "GET") return await query(db, a, route, url, requestId);
    requireThat(post, "RESOURCE_NOT_FOUND");
    const key = string(r.headers.get("idempotency-key"));
    if (route === "evidence")
      return json(
        await upload(
          db,
          env.FILES,
          a,
          key,
          await bytes(r, 5242880),
          requestId,
          env.FILE_SCANNER
            ? async (data, mime) => {
                const verdict = await env.FILE_SCANNER!.fetch(
                  new Request("https://scanner.internal/scan", {
                    method: "POST",
                    headers: { "content-type": mime },
                    body: data,
                  }),
                );
                return (
                  verdict.ok &&
                  ((await verdict.json()) as { clean?: boolean }).clean === true
                );
              }
            : undefined,
          {
            bytes: configuredLimit(env.EVIDENCE_MAX_BYTES, 1073741824),
            files: configuredLimit(env.EVIDENCE_MAX_FILES, 10000),
            hourly: configuredLimit(env.EVIDENCE_HOURLY, 100),
          },
        ),
      );
    const m =
      route.match(/^transfers\/([^/]+)\/(vote|cancel|execute)$/) ??
      route.match(/^purchases\/([^/]+)\/(vote|cancel|complete|exception)$/) ??
      route.match(/^line-groups\/([^/]+)\/(group-policy)$/) ??
      route.match(/^evidence\/([^/]+)\/(parse)$/) ??
      route.match(/^transactions\/([^/]+)\/(reverse|settle)$/) ??
      route.match(/^members\/([^/]+)\/(approve|suspend|reject|leave|role)$/);
    const op =
      (m && route.startsWith("transfers/") ? "transfer-" + m[2] : m?.[2]) ??
      (
        {
          policy: "configure",
          purchases: "submit",
          transfers: "transfer-submit",
          "transfer-rules": "transfer-rule",
          incomes: "income",
          openings: "opening",
          matches: "match",
          imports: "import",
          reconciliations: "reconcile",
        } as Record<string, string>
      )[route];
    requireThat(typeof op === "string", "RESOURCE_NOT_FOUND");
    const input = await body(r);
    if (op === "approve" || op === "role") requireThat(input.role === "MEMBER");
    return json(await execute(db, a, op, m?.[1] ?? "", input, key, requestId));
  } catch (e) {
    const { code } = errorMapping(e);
    return json(
      { error: { code, message: code, details: {}, requestId } },
      statuses[code] ?? 500,
    );
  }
}
export default { fetch: handleWorker };
function handleWorker(r: Request, env: Env) {
  return handle(r, env);
}
