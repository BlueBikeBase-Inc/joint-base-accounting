import {
  guard,
  stmt,
  type Actor,
  type Store,
  type Statement,
} from "../../contracts/src/index.ts";
import { pair, post, account, type Line } from "../../accounting/src/index.ts";
import { available } from "../../treasury/src/index.ts";
import { digest, string, requireThat } from "../../shared-kernel/src/index.ts";
type Row = {
  id: string;
  src: string;
  dst: string;
  source_fund: string;
  destination_fund: string | null;
  initiator: string;
  principal: number;
  surplus: number;
  note: string;
  status: string;
  reverse_of: string | null;
  source_binding: string;
  destination_binding: string;
};
const live =
  " JOIN active_group_accounts_view s ON s.id=b.source_binding AND s.w=t.src JOIN active_group_accounts_view d ON d.id=b.destination_binding AND d.w=t.dst AND d.g=s.g JOIN account_states ls ON ls.w=s.w JOIN account_states ld ON ld.w=d.w ";
const eligible =
  live +
  " WHERE t.id=? AND s.g=? AND ls.phase IN ('ACTIVE','SETTLING') AND ld.phase IN ('ACTIVE','SETTLING')";
function funds(w: string, f: string, amount: number) {
  return guard(
    "(" + available + ")>=?",
    [w, f, w, f, w, f, amount],
    "INSUFFICIENT_AVAILABLE_FUNDS",
  );
}
function noTransferRule(w: string, fund: string) {
  return guard(
    "NOT EXISTS(SELECT 1 FROM transfer_rules WHERE w=? AND fund=?)",
    [w, fund],
    "APPROVAL_REQUIRED",
  );
}
function audit(w: string, m: string, id: string, action: string) {
  return stmt(
    "INSERT INTO audit VALUES(?,?,?,?,?,1,'{}',?,?)",
    w,
    crypto.randomUUID(),
    m,
    "interaccount." + action,
    id,
    id,
    new Date().toISOString(),
  );
}
export async function exchange(
  db: Store,
  a: Actor,
  g: string,
  route: string,
  b: Record<string, unknown> | null,
  key: string,
  verifySender: (subject: string, provider: string) => Promise<void>,
) {
  const w = a.workspace;
  if (!b) {
    const rows = await db.all(
      stmt(
        "SELECT t.id,t.src=? outgoing,t.principal,t.surplus,t.note,t.status,t.reverse_of,c.entity_name,c.src_name,c.dst_name FROM interaccount t JOIN settlement_consent c USING(id) WHERE t.src=? OR t.dst=? ORDER BY t.rowid DESC",
        w,
        w,
        w,
      ),
    );
    const targets = await db.all(
      stmt(
        "SELECT v.id binding,CASE WHEN m.status='ACTIVE' AND m.role='OWNER' THEN (SELECT json_group_array(json_object('id',id,'name',name)) FROM accounts WHERE w=v.w AND kind='FUND' AND active=1) END ownFunds,CASE WHEN v.visible=1 OR m.status='ACTIVE' THEN v.account_name END name FROM active_group_accounts_view v JOIN account_states l ON l.w=v.w LEFT JOIN members m ON m.w=v.w AND m.user=(SELECT user FROM members WHERE w=? AND id=?) WHERE v.g=? AND v.w<>? AND l.phase IN ('ACTIVE','SETTLING') AND (v.visible=1 OR m.status='ACTIVE') ORDER BY v.account_name",
        w,
        a.member,
        g,
        w,
      ),
    );
    return { rows, targets };
  }
  const parts = route.split("/"),
    id = parts[1],
    act = parts[2];
  requireThat(key.length > 0 && key.length <= 128);
  if (route === "settlements" || act === "reverse") {
    const reverse = act === "reverse";
    if (!reverse)
      requireThat(b.classification === "INTERNAL", "POLICY_UNCONFIGURED");
    const old = reverse
      ? await db.one<Row>(
          stmt(
            "SELECT t.*,b.source_binding,b.destination_binding FROM interaccount t JOIN settlement_bindings b USING(id) WHERE t.id=? AND t.dst=? AND t.status IN ('POSTED','REVERSED') AND t.reverse_of IS NULL",
            id,
            w,
          ),
        )
      : null;
    if (reverse) requireThat(old, "PERMISSION_DENIED");
    const binding = old?.source_binding ?? string(b.binding),
      srcFund = old?.destination_fund ?? string(b.fund),
      principal = old?.principal ?? b.principal,
      surplus = old?.surplus ?? b.surplus,
      note = string(b.note).trim();
    requireThat(
      typeof principal === "number" &&
        typeof surplus === "number" &&
        Number.isSafeInteger(principal) &&
        Number.isSafeInteger(surplus) &&
        principal >= 0 &&
        surplus >= 0 &&
        Number.isSafeInteger(principal + surplus) &&
        principal + surplus > 0 &&
        note.length > 0 &&
        note.length <= 300,
    );
    const hash = await digest(
      JSON.stringify([
        g,
        binding,
        srcFund,
        principal,
        surplus,
        note,
        old?.id,
        b.entity,
        b.sameEntity,
        b.destinationFund,
      ]),
    );
    const replay = async () => {
      const prev = await db.one<{ id: string; request_hash: string }>(
        stmt(
          "SELECT t.id,b.request_hash FROM interaccount t JOIN settlement_bindings b USING(id) WHERE t.src=? AND t.initiator=? AND t.request_key=?",
          w,
          a.member,
          key,
        ),
      );
      if (prev) requireThat(prev.request_hash === hash, "IDEMPOTENCY_CONFLICT");
      return prev && { id: prev.id };
    };
    const prior = await replay();
    if (prior) return prior;
    const target = await db.one<{ w: string }>(
      stmt(
        "SELECT w FROM active_group_accounts_view WHERE g=? AND id=? AND w<>? AND (?=1 OR visible=1 OR EXISTS(SELECT 1 FROM members m WHERE m.w=active_group_accounts_view.w AND m.user=(SELECT user FROM members WHERE w=? AND id=?) AND m.status='ACTIVE'))",
        g,
        binding,
        w,
        Number(reverse),
        w,
        a.member,
      ),
    );
    requireThat(target, "PERMISSION_DENIED");
    const entity = string(b.entity).trim();
    requireThat(
      entity.length > 0 && entity.length <= 120 && b.sameEntity === true,
    );
    const dual = await db.one<{ id: string }>(
      stmt(
        "SELECT other.id FROM members other JOIN members me ON me.user=other.user WHERE me.w=? AND me.id=? AND other.w=? AND other.role='OWNER' AND other.status='ACTIVE'",
        w,
        a.member,
        target.w,
      ),
    );
    if (dual)
      requireThat(
        typeof b.destinationFund === "string" || !!old,
        "INVALID_INPUT",
      );
    const tx = crypto.randomUUID(),
      plan: Statement[] = [
        account(a, srcFund, "FUND"),
        noTransferRule(w, srcFund),
        funds(w, srcFund, principal + surplus),
      ];
    if (reverse)
      plan.push(
        guard(
          "NOT EXISTS(SELECT 1 FROM interaccount WHERE reverse_of=? AND status!='CANCELLED')",
          [id],
          "VERSION_CONFLICT",
        ),
      );
    plan.push(
      stmt(
        "INSERT INTO interaccount(id,src,dst,source_fund,principal,surplus,classification,note,initiator,request_key,created,status,reverse_of) VALUES(?,?,?,?,?,?,'INTERNAL',?,?,?,?,'PENDING',?)",
        tx,
        w,
        target.w,
        srcFund,
        principal,
        surplus,
        note,
        a.member,
        key,
        new Date().toISOString(),
        old?.id ?? null,
      ),
      stmt(
        "INSERT INTO settlement_bindings SELECT ?,s.id,d.id,? FROM active_group_accounts_view s JOIN active_group_accounts_view d ON d.g=s.g WHERE s.g=? AND s.w=? AND d.id=?",
        tx,
        hash,
        g,
        w,
        binding,
      ),
      guard(
        "EXISTS(SELECT 1 FROM interaccount t JOIN settlement_bindings b USING(id)" +
          eligible +
          ")",
        [tx, g],
        "INVALID_STATE_TRANSITION",
      ),
      audit(w, a.member, tx, "requested"),
    );
    plan.push(
      stmt(
        "INSERT INTO settlement_consent SELECT ?,?,s.name,d.name FROM workspaces s,workspaces d WHERE s.id=? AND d.id=?",
        tx,
        entity,
        w,
        target.w,
      ),
    );
    if (old)
      plan.push(
        guard(
          "EXISTS(SELECT 1 FROM settlement_consent WHERE id=? AND entity_name=?)",
          [old.id, entity],
          "INVALID_INPUT",
        ),
      );
    if (dual)
      plan.push(
        ...(await postingPlan(
          db,
          { ...a, workspace: target.w, member: dual.id },
          g,
          {
            id: tx,
            src: w,
            source_fund: srcFund,
            initiator: a.member,
            principal,
            surplus,
            reverse_of: old?.id ?? null,
          },
          old?.source_fund ?? string(b.destinationFund),
        )),
      );
    try {
      await db.commit(plan);
    } catch (e) {
      const p = await replay();
      if (p) return p;
      throw e;
    }
    return { id: tx };
  }
  const t = await db.one<Row>(
    stmt(
      "SELECT t.*,b.source_binding,b.destination_binding FROM interaccount t JOIN settlement_bindings b USING(id) WHERE t.id=? AND (t.src=? OR t.dst=?)",
      id,
      w,
      w,
    ),
  );
  requireThat(t, "PERMISSION_DENIED");
  if (act === "cancel") {
    await db.commit([
      stmt(
        "UPDATE interaccount SET status='CANCELLED' WHERE id=? AND status='PENDING'",
        id,
      ),
      guard("changes()=1", [], "VERSION_CONFLICT"),
      audit(w, a.member, id, "cancelled"),
    ]);
    return { id };
  }
  requireThat(act === "accept" && t.dst === w, "PERMISSION_DENIED");
  requireThat(
    b.sameEntity === true &&
      (await db.one(
        stmt(
          "SELECT 1 FROM settlement_consent WHERE id=? AND entity_name=?",
          id,
          string(b.entity),
        ),
      )),
    "PERMISSION_DENIED",
  );
  const checked = Date.now();
  const sender = await db.one<{ subject: string; provider: string }>(
    stmt(
      "SELECT u.subject,u.provider FROM members m JOIN users u ON u.id=m.user WHERE m.w=? AND m.id=? AND m.role='OWNER' AND m.status='ACTIVE'",
      t.src,
      t.initiator,
    ),
  );
  requireThat(sender, "PERMISSION_DENIED");
  await verifySender(sender.subject, sender.provider);
  const destFund = string(b.fund);
  if (t.status === "POSTED") {
    requireThat(t.destination_fund === destFund, "IDEMPOTENCY_CONFLICT");
    return { id };
  }
  const plan = [
    guard(
      "NOT EXISTS(SELECT 1 FROM member_departures WHERE g=? AND subject=? AND at>=?)",
      [g, sender.subject, checked],
      "PERMISSION_DENIED",
    ),
    ...(await postingPlan(db, a, g, t, destFund)),
  ];
  try {
    await db.commit(plan);
  } catch (err) {
    const result = await db.one(
      stmt(
        "SELECT 1 FROM interaccount WHERE id=? AND dst=? AND status='POSTED' AND destination_fund=?",
        id,
        w,
        destFund,
      ),
    );
    if (!result) throw err;
  }
  return { id };
}
async function postingPlan(
  db: Store,
  a: Actor,
  g: string,
  t: Pick<
    Row,
    | "id"
    | "src"
    | "source_fund"
    | "initiator"
    | "principal"
    | "surplus"
    | "reverse_of"
  >,
  destFund: string,
) {
  const id = t.id;
  const total = t.principal + t.surplus,
    srcActor = { ...a, workspace: t.src, member: t.initiator },
    when = new Date().toISOString();
  const plan: Statement[] = [
    guard(
      "EXISTS(SELECT 1 FROM interaccount t JOIN settlement_bindings b USING(id)" +
        eligible +
        " AND t.status='PENDING' AND EXISTS(SELECT 1 FROM members z WHERE z.w=t.dst AND z.id=? AND z.role='OWNER' AND z.status='ACTIVE') AND EXISTS(SELECT 1 FROM members m WHERE m.w=t.src AND m.id=t.initiator AND m.role='OWNER' AND m.status='ACTIVE'))",
      [id, g, a.member],
      "VERSION_CONFLICT",
    ),
    noTransferRule(t.src, t.source_fund),
    funds(t.src, t.source_fund, total),
    account(srcActor, t.source_fund, "FUND"),
    account(a, destFund, "FUND"),
  ];
  if (t.reverse_of) {
    const orig = await db.one<Row>(
      stmt(
        "SELECT * FROM interaccount WHERE id=? AND status='POSTED'",
        t.reverse_of,
      ),
    );
    requireThat(
      orig && orig.source_fund === destFund,
      "INVALID_STATE_TRANSITION",
    );
    plan.push(
      stmt(
        "UPDATE interaccount SET status='REVERSED' WHERE id=? AND status='POSTED'",
        t.reverse_of,
      ),
      guard("changes()=1", [], "VERSION_CONFLICT"),
    );
  }
  for (const [actor, fund, outgoing] of [
    [srcActor, t.source_fund, true],
    [a, destFund, false],
  ] as const) {
    const offset = "interaccount-equity";
    plan.push(
      stmt(
        "INSERT INTO accounts VALUES(?,?,'会計間振替','EQUITY',1) ON CONFLICT(w,id) DO NOTHING",
        actor.workspace,
        offset,
      ),
      account(actor, offset, "EQUITY"),
    );
    const lines: Line[] = outgoing
      ? pair(offset, fund, total)
      : pair(fund, offset, total);
    const e = crypto.randomUUID();
    plan.push(
      ...post(actor, e, "INTERACCOUNT", id, when, when, lines),
      stmt(
        "INSERT INTO settlement_lines VALUES(?,?,?)",
        id,
        actor.workspace,
        e,
      ),
      audit(
        actor.workspace,
        actor.member,
        id,
        t.reverse_of ? "reversal-posted" : "posted",
      ),
    );
  }
  plan.push(
    stmt(
      "UPDATE interaccount SET status='POSTED',destination_fund=?,accepted_by=? WHERE id=? AND status='PENDING'",
      destFund,
      a.member,
      id,
    ),
    guard("changes()=1", [], "VERSION_CONFLICT"),
  );
  return plan;
}
