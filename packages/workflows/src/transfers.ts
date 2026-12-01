import {
  stmt,
  guard,
  type Store,
  type Actor,
  type Statement,
} from "../../contracts/src/index.ts";
import {
  positive,
  string,
  requireThat,
} from "../../shared-kernel/src/index.ts";
import { account, post, pair } from "../../accounting/src/index.ts";
import { available } from "../../treasury/src/index.ts";
import { links } from "../../evidence/src/index.ts";
interface Policy {
  eligible: string[];
  required: number;
  self: boolean;
  execute: string[];
  cancel: string[];
  noVote: "RECORD_ONLY" | "REJECT_WHEN_IMPOSSIBLE";
  evidenceRequired: boolean;
}
function rule(value: unknown): Policy {
  const p = value as Policy;
  requireThat(
    p &&
      [p.eligible, p.execute, p.cancel].every(
        (xs) =>
          Array.isArray(xs) &&
          xs.length > 0 &&
          xs.every((x) => typeof x === "string" && x.length > 0) &&
          new Set(xs).size === xs.length,
      ) &&
      positive(p.required) <= p.eligible.length &&
      ["RECORD_ONLY", "REJECT_WHEN_IMPOSSIBLE"].includes(p.noVote) &&
      typeof p.self === "boolean" &&
      typeof p.evidenceRequired === "boolean",
  );
  return p;
}
export async function transferPlan(
  db: Store,
  a: Actor,
  op: string,
  id: string,
  b: Record<string, unknown>,
  at: string,
  uuid: () => string,
  instant: (v: unknown) => string,
) {
  const w = a.workspace,
    plan: Statement[] = [];
  let version = 1,
    event = "",
    detail: Record<string, unknown> = {};
  if (op === "transfer-rule" || op === "transfer-submit") {
    const src = string(b.src);
    plan.push(account(a, src, "FUND"));
    if (op === "transfer-rule") {
      const p = rule(b.policy),
        v = b.expectedVersion;
      requireThat(typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
      version = v + 1;
      for (const m of new Set([...p.eligible, ...p.cancel, ...p.execute]))
        plan.push(
          guard(
            "EXISTS(SELECT 1 FROM members WHERE w=? AND id=? AND status='ACTIVE' AND role IN ('OWNER','OPERATOR'))",
            [w, m],
            "INVALID_INPUT",
          ),
        );
      plan.push(
        guard(
          "coalesce((SELECT version FROM transfer_rules WHERE w=? AND fund=?),0)=?",
          [w, src, v],
          "VERSION_CONFLICT",
        ),
        stmt(
          "INSERT INTO transfer_rules VALUES(?,?,?,?) ON CONFLICT(w,fund) DO UPDATE SET version=excluded.version,policy=excluded.policy",
          w,
          src,
          version,
          JSON.stringify(p),
        ),
      );
      detail = { src, policy: p };
      event = "transfer.rule";
    } else {
      const dst = string(b.dst),
        amount = positive(b.amount),
        planned = string(b.planned);
      requireThat(
        src !== dst &&
          /^\d{4}-\d\d-\d\d$/.test(planned) &&
          Number.isFinite(Date.parse(planned)) &&
          new Date(planned).toISOString().slice(0, 10) === planned,
      );
      const row = await db.one<{ policy: string; version: number }>(
        stmt("SELECT * FROM transfer_rules WHERE w=? AND fund=?", w, src),
      );
      requireThat(row, "POLICY_UNCONFIGURED");
      const p = rule(JSON.parse(row.policy));
      const eligible = p.eligible.filter((m) => p.self || m !== a.member);
      requireThat(eligible.length >= p.required, "POLICY_UNCONFIGURED");
      for (const m of new Set([...eligible, ...p.execute, ...p.cancel]))
        plan.push(
          guard(
            "EXISTS(SELECT 1 FROM members WHERE w=? AND id=? AND status='ACTIVE' AND role IN ('OWNER','OPERATOR'))",
            [w, m],
            "POLICY_UNCONFIGURED",
          ),
        );
      plan.push(
        account(a, dst, "FUND"),
        guard(
          "EXISTS(SELECT 1 FROM transfer_rules WHERE w=? AND fund=? AND version=?)",
          [w, src, row.version],
          "VERSION_CONFLICT",
        ),
        stmt(
          "INSERT INTO transfers VALUES(?,?,?,?,?,?,?,?,?,?,?,1,'PENDING',NULL,NULL)",
          w,
          id,
          src,
          dst,
          amount,
          string(b.purpose),
          b.note ? string(b.note) : "",
          planned,
          a.member,
          at,
          JSON.stringify({ ...p, eligible }),
        ),
      );
      event = "transfer.submitted";
    }
  } else {
    const t = await db.one<{
      status: string;
      version: number;
      policy: string;
      src: string;
      dst: string;
      amount: number;
    }>(stmt("SELECT * FROM transfers WHERE w=? AND id=?", w, id));
    requireThat(t, "RESOURCE_NOT_FOUND");
    const p = rule(JSON.parse(t.policy));
    requireThat(t.version === positive(b.expectedVersion), "VERSION_CONFLICT");
    version = t.version + 1;
    plan.push(
      guard(
        "EXISTS(SELECT 1 FROM transfers WHERE w=? AND id=? AND version=? AND status=?)",
        [w, id, version - 1, t.status],
        "VERSION_CONFLICT",
      ),
    );
    if (op === "transfer-cancel") {
      requireThat(
        ["PENDING", "APPROVED"].includes(t.status),
        "INVALID_STATE_TRANSITION",
      );
      requireThat(p.cancel.includes(a.member), "PERMISSION_DENIED");
      detail = { reason: string(b.reason) };
      plan.push(
        stmt(
          "UPDATE transfers SET status='CANCELLED',reason=?,version=version+1 WHERE w=? AND id=?",
          String(detail.reason),
          w,
          id,
        ),
      );
      event = "transfer.cancelled";
    } else {
      plan.push(account(a, t.src, "FUND"), account(a, t.dst, "FUND"));
      const funds = (minimum: number) =>
        guard(
          "(" + available + ")>=?",
          [w, t.src, w, t.src, w, t.src, minimum],
          "INSUFFICIENT_AVAILABLE_FUNDS",
        );
      if (op === "transfer-vote") {
        requireThat(t.status === "PENDING", "INVALID_STATE_TRANSITION");
        requireThat(p.eligible.includes(a.member), "PERMISSION_DENIED");
        requireThat(b.decision === "YES" || b.decision === "NO");
        const votes = await db.one<{ n: number; no: number }>(
          stmt(
            "SELECT count(*) FILTER(WHERE decision='YES') n,count(*) FILTER(WHERE decision='NO') no FROM transfer_votes WHERE w=? AND t=?",
            w,
            id,
          ),
        );
        const approve =
          (votes?.n ?? 0) + (b.decision === "YES" ? 1 : 0) >= p.required;
        plan.push(
          guard(
            "NOT EXISTS(SELECT 1 FROM transfer_votes WHERE w=? AND t=? AND m=?)",
            [w, id, a.member],
            "INVALID_STATE_TRANSITION",
          ),
          stmt(
            "INSERT INTO transfer_votes VALUES(?,?,?,?,?)",
            w,
            id,
            a.member,
            b.decision,
            at,
          ),
        );
        const rejected =
          p.noVote === "REJECT_WHEN_IMPOSSIBLE" &&
          p.eligible.length - (votes?.no ?? 0) - (b.decision === "NO" ? 1 : 0) <
            p.required;
        if (approve) plan.push(funds(t.amount));
        plan.push(
          stmt(
            "UPDATE transfers SET status=?,version=version+1 WHERE w=? AND id=?",
            approve ? "APPROVED" : rejected ? "REJECTED" : "PENDING",
            w,
            id,
          ),
        );
        event = approve
          ? "transfer.approved"
          : rejected
            ? "transfer.rejected"
            : "transfer.voted";
        detail = { decision: b.decision };
      } else {
        requireThat(
          op === "transfer-execute" && t.status === "APPROVED",
          "INVALID_STATE_TRANSITION",
        );
        requireThat(p.execute.includes(a.member), "PERMISSION_DENIED");
        requireThat(positive(b.actualAmount) === t.amount, "APPROVAL_REQUIRED");
        const entry = uuid(),
          occurred = instant(b.occurredAt);
        requireThat(occurred <= at);
        plan.push(
          funds(0),
          ...post(
            a,
            entry,
            "TRANSFER",
            id,
            occurred,
            at,
            pair(t.dst, t.src, t.amount),
          ),
          ...links(a, entry, b.evidenceIds, p.evidenceRequired),
          stmt(
            "UPDATE transfers SET status='EXECUTED',entry=?,version=version+1 WHERE w=? AND id=?",
            entry,
            w,
            id,
          ),
        );
        detail = { entry };
        event = "transfer.executed";
      }
    }
  }
  return { plan, version, event, detail };
}
