export type Bind = string | number | null;
export interface Statement {
  sql: string;
  args: Bind[];
}
export const stmt = (sql: string, ...args: Bind[]): Statement => ({
  sql,
  args,
});
export function guard(predicate: string, args: Bind[], code: string) {
  return stmt(
    "INSERT INTO checks(ok,code) SELECT CASE WHEN (" +
      predicate +
      ") THEN 1 ELSE 0 END,?",
    ...args,
    code,
  );
}
export interface Actor {
  workspace: string;
  member: string;
  session: string;
}
export interface Store {
  one<T>(query: Statement): Promise<T | null>;
  all<T>(query: Statement): Promise<T[]>;
  commit(plan: Statement[]): Promise<void>;
}
export interface EventEnvelope<T> {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  workspaceId: string;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  correlationId: string;
  causationId?: string;
  payload: T;
}
export const statuses: Record<string, number> = {
  RATE_LIMITED: 429,
  INVALID_INPUT: 400,
  AUTHENTICATION_REQUIRED: 401,
  MEMBERSHIP_NOT_APPROVED: 403,
  PERMISSION_DENIED: 403,
  RESOURCE_NOT_FOUND: 404,
  INVALID_STATE_TRANSITION: 409,
  VERSION_CONFLICT: 409,
  INSUFFICIENT_AVAILABLE_FUNDS: 409,
  APPROVAL_REQUIRED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  EVIDENCE_REQUIRED: 422,
  POLICY_UNCONFIGURED: 409,
  INTERNAL_ERROR: 500,
};

export type SummaryKind = "balance" | "monthly" | "recent" | "pending";
export type Screen =
  | "dashboard"
  | "reports"
  | "transactions"
  | "purchases"
  | "transfers"
  | "advances"
  | "incomes"
  | "evidence"
  | "members";
export interface WorkspaceContext {
  workspace: string;
}
export interface ActorContext extends WorkspaceContext {
  member: string;
}
export type CorrelationId = string;
export interface RequestContext extends ActorContext {
  correlationId: CorrelationId;
  gate: { sql: string; args: Bind[] };
}
export type QueryResult = Record<string, string | number>[];
export interface CommandResult {
  id: string;
  version: number;
}
export type Authentication<I, O> = (input: I) => Promise<O>;
export type Authorization = (ctx: RequestContext) => Promise<void>;
export type InputValidation<T> = (input: unknown) => T;
export interface Logging {
  write(correlationId: string, outcome: string): void;
}
export interface Audit {
  record(outcome: string): Promise<void>;
}
export interface Idempotency {
  key: string;
}
export function errorMapping(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const code =
    Object.keys(statuses).find((k) => message.includes(k)) ?? "INTERNAL_ERROR";
  return { code, status: statuses[code] };
}
export const topics: Record<string, Screen> = {
  "workspace.created": "dashboard",
  "transfer.submitted": "transfers",
  "transfer.rejected": "transfers",
  "transfer.approved": "transfers",
  "transfer.cancelled": "transfers",
  "transfer.executed": "transfers",
  "purchase.submitted": "purchases",
  "purchase.approved": "purchases",
  "purchase.rejected": "purchases",
  "purchase.cancelled": "purchases",
  "purchase.completed": "purchases",
  "journal.posted": "transactions",
  "journal.reversed": "transactions",
  "account.reconciled": "evidence",
  "member.joined": "members",
  "member.approve": "members",
};
export function deepLink(
  base: string,
  screen: Screen,
  binding?: string,
  notice?: string,
) {
  const u = new URL(base);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw Error("POLICY_UNCONFIGURED");
  u.searchParams.set("screen", screen);
  if (binding) u.searchParams.set("b", binding);
  if (notice) u.searchParams.set("notice", notice);
  return u.href;
}
