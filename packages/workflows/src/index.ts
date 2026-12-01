import { transferPlan } from "./transfers.ts";
import { groupCommand } from "../../group-admin/src/index.ts";
import {
  stmt,
  guard,
  type Actor,
  type Store,
  type Statement,
} from "../../contracts/src/index.ts";
import {
  operations,
  authorize,
  membershipChange,
} from "../../identity/src/index.ts";
import { account, pair, post, type Line } from "../../accounting/src/index.ts";
import * as purchases from "../../procurement/src/index.ts";
import {
  reserve,
  release,
  available,
  newAdvance,
  markSettled,
} from "../../treasury/src/index.ts";
import {
  importRows,
  reconcile,
  match,
} from "../../reconciliation/src/index.ts";
import { links, parsed } from "../../evidence/src/index.ts";
import { record } from "../../audit/src/index.ts";
import {
  enqueue,
  recipients,
  approvedEvent,
} from "../../notification/src/index.ts";
import {
  digest,
  positive,
  requireThat,
  string,
} from "../../shared-kernel/src/index.ts";
type Body = Record<string, unknown>;
interface Result {
  id: string;
  version: number;
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, stable(v)]),
    );
  return value;
}
export function instant(v: unknown) {
  const s = string(v);
  requireThat(
    /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(s) &&
      Number.isFinite(Date.parse(s)),
  );
  return new Date(s).toISOString();
}
export async function execute(
  db: Store,
  a: Actor,
  op: string,
  target: string,
  b: Body,
  key: string,
  request: string,
  now = () => new Date(),
  uuid: () => string = () => crypto.randomUUID(),
): Promise<Result> {
  requireThat(b.currency === undefined || b.currency === "JPY");
  string(key);
  requireThat(key.length <= 128);
  const owner = [
    "bind",
    "unbind",
    "group-policy",
    "approve",
    "suspend",
    "configure",
    "transfer-rule",
    "reject",
    "leave",
    "role",
  ].includes(op);
  const auth = authorize(a, owner);
  await db.commit([auth]);
  const operation = JSON.stringify([op, target]);
  const hash = await digest(JSON.stringify(stable(b)));
  async function replay() {
    const row = await db.one<{ hash: string; result: string }>(
      stmt(
        "SELECT hash,result FROM idempotency WHERE w=? AND actor=? AND operation=? AND key=?",
        a.workspace,
        a.member,
        operation,
        key,
      ),
    );
    if (!row) return null;
    await db.commit([auth]);
    requireThat(row.hash === hash, "IDEMPOTENCY_CONFLICT");
    return JSON.parse(row.result) as Result;
  }
  const old = await replay();
  if (old) return old;
  try {
    const id = target || uuid(),
      at = now().toISOString(),
      w = a.workspace;
    const plan: Statement[] = [auth];
    let version = 1,
      detail = {},
      event = op,
      resultId = id;
    if (op.startsWith("transfer-")) {
      const change = await transferPlan(db, a, op, id, b, at, uuid, instant);
      plan.push(...change.plan);
      ({ version, event, detail } = change);
    } else if (["bind", "unbind", "group-policy"].includes(op)) {
      const change = groupCommand(a, op, id, b);
      plan.push(...change.plan);
      version = change.version;
      event = "group." + op;
      detail =
        op === "group-policy"
          ? { scopes: b.scopes, topics: b.topics, publishName: b.publishName }
          : {};
    } else if (op === "configure") {
      plan.push(...purchases.configure(a, b.policy, b.expectedVersion));
      version = (b.policy as { version: number }).version;
      resultId = w;
      event = "policy.updated";
      detail = { policy: b.policy };
    } else if (owner) {
      const v = positive(b.expectedVersion);
      version = v + 1;
      if ((op === "approve" || op === "role") && b.role === "MEMBER") {
        const grants = b.operations;
        requireThat(
          Array.isArray(grants) &&
            grants.every(
              (k) => typeof k === "string" && Object.hasOwn(operations, k),
            ) &&
            new Set(grants).size === grants.length,
        );
        plan.push(
          ...membershipChange(a, id, op, v, "OPERATOR"),
          stmt("DELETE FROM member_operations WHERE w=? AND m=?", w, id),
          ...grants.map((k) =>
            stmt("INSERT INTO member_operations VALUES(?,?,?)", w, id, k),
          ),
        );
        detail = { operations: grants };
      } else plan.push(...membershipChange(a, id, op, v, b.role));
      event = "member." + op;
    } else if (op === "income") {
      const fund = string(b.paymentAccountId),
        income = string(b.incomeAccountId);
      detail = {
        description: string(b.description),
        category: string(b.category),
      };
      plan.push(
        account(a, fund, "FUND"),
        account(a, income, "INCOME"),
        ...post(
          a,
          id,
          "INCOME",
          id,
          instant(b.occurredAt),
          at,
          pair(fund, income, positive(b.amount)),
        ),
      );
      event = "journal.posted";
    } else if (op === "exception") {
      await purchases.get(db, a, id);
      resultId = uuid();
      plan.push(
        purchases.exception(
          a,
          resultId,
          id,
          positive(b.actualAmount),
          instant(b.occurredAt),
          string(b.reason),
        ),
      );
      detail = { purchaseId: id, exceptionId: resultId };
      event = "payment.reported";
    } else if (op === "opening") {
      const ws = await db.one<{ policy: string | null }>(
        stmt("SELECT policy FROM workspaces WHERE id=?", w),
      );
      requireThat(ws?.policy, "POLICY_UNCONFIGURED");
      const opening = JSON.parse(ws.policy).openingMembers;
      requireThat(
        Array.isArray(opening) && opening.includes(a.member),
        "PERMISSION_DENIED",
      );
      const fund = string(b.paymentAccountId),
        equity = string(b.equityAccountId);
      plan.push(
        guard(
          "EXISTS(SELECT 1 FROM workspaces WHERE id=? AND policy=?)",
          [w, ws.policy],
          "VERSION_CONFLICT",
        ),
        account(a, fund, "FUND"),
        account(a, equity, "EQUITY"),
        guard(
          "NOT EXISTS(SELECT 1 FROM lines WHERE w=? AND account=?)",
          [w, fund],
          "INVALID_STATE_TRANSITION",
        ),
        ...post(
          a,
          id,
          "OPENING",
          fund,
          instant(b.occurredAt),
          at,
          pair(fund, equity, positive(b.amount)),
        ),
        ...links(a, id, b.evidenceIds, true),
      );
      event = "opening.posted";
    } else if (op === "submit") {
      const ws = await db.one<{ policy: string | null }>(
        stmt("SELECT policy FROM workspaces WHERE id=?", w),
      );
      const raw = ws?.policy;
      requireThat(raw, "POLICY_UNCONFIGURED");
      const pol = purchases.policy(raw);
      plan.push(
        account(a, pol.fund, "FUND"),
        account(a, pol.expense, "EXPENSE"),
        ...purchases.submit(a, id, b, raw, pol, at),
      );
      event = "purchase.submitted";
    } else if (["cancel", "vote", "complete"].includes(op)) {
      const p = await purchases.get(db, a, id),
        pol = purchases.policy(p.policy);
      version = p.version + 1;
      plan.push(
        purchases.state(
          a,
          p,
          b.expectedVersion,
          op === "vote"
            ? ["PENDING"]
            : op === "cancel"
              ? ["PENDING", "DRAFT", "APPROVED"]
              : ["APPROVED"],
        ),
      );
      if (op === "cancel") {
        requireThat(pol.cancel.includes(a.member), "PERMISSION_DENIED");
        plan.push(
          purchases.cancel(a, id, b),
          ...release(a, id, false, p.status === "APPROVED"),
        );
        detail = { from: p.status, reason: b.reason, note: b.note ?? null };
        event = "purchase.cancelled";
      } else if (op === "vote") {
        plan.push(
          ...purchases.vote(a, id, b, at),
          account(a, pol.fund, "FUND"),
          reserve(a, id, pol.fund, p.estimate, pol.required),
          purchases.afterVote(a, id),
        );
        event = "purchase.voted";
      } else {
        requireThat(pol.complete.includes(a.member), "PERMISSION_DENIED");
        const amount = positive(b.actualAmount);
        requireThat(amount <= p.estimate, "APPROVAL_REQUIRED");
        const advance = b.paymentMethod === "ADVANCE";
        requireThat(
          advance ||
            b.paymentMethod === undefined ||
            b.paymentMethod === "DIRECT",
        );
        const credit = advance ? pol.advance?.liability : pol.fund;
        requireThat(credit && b.paymentAccountId === credit, "INVALID_INPUT");
        if (advance)
          requireThat(
            pol.reserveMode === "HOLD_ADVANCES" &&
              pol.advance &&
              amount <= pol.advance.limit,
            "APPROVAL_REQUIRED",
          );
        const entry = uuid();
        plan.push(
          account(a, pol.fund, "FUND"),
          account(a, pol.expense, "EXPENSE"),
          account(a, credit, advance ? "PAYABLE" : "FUND"),
          ...release(a, id, true, true),
          purchases.complete(a, id),
          ...post(
            a,
            entry,
            "PURCHASE",
            id,
            instant(b.occurredAt),
            at,
            pair(pol.expense, credit, amount),
          ),
          ...links(a, entry, b.evidenceIds, pol.evidenceRequired),
        );
        if (advance) plan.push(newAdvance(a, entry, credit, pol.fund, amount));
        detail = { entry, actualAmount: amount };
        event = "purchase.completed";
      }
    } else if (op === "settle") {
      const row = await db.one<{
        amount: number;
        fund: string;
        liability: string;
        policy: string;
      }>(
        stmt(
          "SELECT d.*,p.policy FROM advances d JOIN entries e ON e.w=d.w AND e.id=d.e JOIN purchases p ON p.w=e.w AND p.id=e.ref WHERE d.w=? AND d.e=?",
          w,
          id,
        ),
      );
      requireThat(row, "RESOURCE_NOT_FOUND");
      const pol = purchases.policy(row.policy);
      requireThat(
        pol.advance?.settlers.includes(a.member),
        "PERMISSION_DENIED",
      );
      const entry = uuid();
      plan.push(
        account(a, row.fund, "FUND"),
        account(a, row.liability, "PAYABLE"),
        guard(
          "EXISTS(SELECT 1 FROM advances WHERE w=? AND e=? AND settled IS NULL)",
          [w, id],
          "INVALID_STATE_TRANSITION",
        ),
        ...post(
          a,
          entry,
          "SETTLEMENT",
          id,
          instant(b.occurredAt),
          at,
          pair(row.liability, row.fund, row.amount),
        ),
        markSettled(a, id, entry),
      );
      resultId = entry;
      detail = { entry };
      event = "advance.settled";
    } else if (op === "reverse") {
      plan.push(
        guard(
          "EXISTS(SELECT 1 FROM workspaces w,json_each(w.policy,'$.reversalMembers') m WHERE w.id=? AND m.value=?)",
          [w, a.member],
          "PERMISSION_DENIED",
        ),
      );
      const original = await db.one<{ source: string }>(
        stmt(
          "SELECT source FROM entries WHERE w=? AND id=? AND status='POSTED'",
          w,
          id,
        ),
      );
      requireThat(original, "RESOURCE_NOT_FOUND");
      requireThat(
        ["INCOME", "TRANSFER"].includes(original.source),
        "POLICY_UNCONFIGURED",
      );
      const rows = await db.all<Line>(
        stmt(
          "SELECT account,side,amount FROM lines WHERE w=? AND e=? ORDER BY n",
          w,
          id,
        ),
      );
      const entry = uuid();
      const cash = rows.find((l) => l.side === "DEBIT");
      requireThat(cash);
      plan.push(
        guard(
          "NOT EXISTS(SELECT 1 FROM entries WHERE w=? AND reversal=?)",
          [w, id],
          "INVALID_STATE_TRANSITION",
        ),
        guard(
          "(" + available + ")>=?",
          [w, cash.account, w, cash.account, w, cash.account, cash.amount],
          "INSUFFICIENT_AVAILABLE_FUNDS",
        ),
        ...post(
          a,
          entry,
          "REVERSAL",
          id,
          instant(b.occurredAt),
          at,
          rows.map((l) => ({
            ...l,
            side: l.side === "DEBIT" ? "CREDIT" : "DEBIT",
          })),
          id,
        ),
      );
      resultId = entry;
      detail = { entry, reason: string(b.reason) };
      event = "journal.reversed";
    } else if (op === "import") {
      plan.push(...importRows(a, b));
      event = "statement.imported";
    } else if (op === "parse") {
      plan.push(...parsed(a, id, b, at));
      event = "evidence.parsed";
    } else if (op === "match") {
      plan.push(...match(a, b, at));
      event = "statement.reviewed";
    } else if (op === "reconcile") {
      plan.push(...reconcile(a, id, b, instant(b.asOf)));
      event = "account.reconciled";
    } else {
      requireThat(false, "RESOURCE_NOT_FOUND");
    }
    const result = { id: resultId, version };
    const envelope = {
      eventId: uuid(),
      eventType: event,
      schemaVersion: 1,
      workspaceId: w,
      aggregateId: id,
      aggregateVersion: version,
      occurredAt: at,
      correlationId: request,
      payload: {},
    };
    plan.push(
      record(
        a,
        uuid(),
        event,
        id,
        version,
        JSON.stringify(detail),
        request,
        at,
      ),
      enqueue(envelope),
      recipients(envelope.eventId, w),
    );
    if (op === "vote") {
      const approved = {
        ...envelope,
        eventId: uuid(),
        eventType: "purchase.approved",
      };
      plan.push(approvedEvent(approved), recipients(approved.eventId, w));
    }
    plan.push(
      stmt(
        "INSERT INTO idempotency VALUES(?,?,?,?,?,?)",
        w,
        a.member,
        operation,
        key,
        hash,
        JSON.stringify(result),
      ),
    );
    await db.commit(plan);
    return result;
  } catch (error) {
    const previous = await replay();
    if (previous) return previous;
    throw error;
  }
}

export { download, upload } from "./files.ts";
export { lifecycle } from "./lifecycle.ts";
export { exchange } from "./interaccount.ts";
