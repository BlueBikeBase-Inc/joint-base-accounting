import {
  stmt,
  guard,
  topics,
  type Actor,
  type Statement,
  type Store,
} from "../../contracts/src/index.ts";
import {
  positive,
  requireThat,
  string,
} from "../../shared-kernel/src/index.ts";
const scopeNames = ["balance", "monthly", "recent", "pending"];
function selection(input: unknown, allowed: string[]) {
  requireThat(
    Array.isArray(input) &&
      input.every((x) => typeof x === "string" && allowed.includes(x)) &&
      new Set(input).size === input.length,
  );
  return JSON.stringify(input);
}
export function groupCommand(
  a: Actor,
  op: string,
  id: string,
  b: Record<string, unknown>,
): { plan: Statement[]; version: number } {
  requireThat(op === "unbind" || op === "group-policy", "PERMISSION_DENIED");
  const v = positive(b.expectedVersion);
  const plan = [
    stmt(
      "UPDATE line_group_bindings SET version=version+1 WHERE w=? AND id=? AND version=? AND ended_at IS NULL",
      a.workspace,
      id,
      v,
    ),
    guard("changes()=1", [], "VERSION_CONFLICT"),
  ];
  if (op === "unbind")
    plan.push(
      stmt(
        "UPDATE line_group_bindings SET ended_at=unixepoch(),ended_by=? WHERE id=?",
        a.member,
        id,
      ),
    );
  else
    plan.push(
      stmt(
        "UPDATE line_group_policies SET scopes=?,topics=? WHERE binding=?",
        selection(b.scopes, scopeNames),
        selection(b.topics, Object.keys(topics)),
        id,
      ),
    );
  if (op === "group-policy" && b.publishName !== undefined) {
    requireThat(typeof b.publishName === "boolean");
    plan.push(
      stmt(
        "INSERT INTO onboarding_names VALUES(?,?) ON CONFLICT(binding) DO UPDATE SET visible=excluded.visible",
        id,
        Number(b.publishName),
      ),
    );
  }
  return { plan, version: v + 1 };
}
export { issueCode, linkAction, refreshName } from "./codes.ts";
export { onboarding } from "./onboarding.ts";
export {
  recoverWorkspace,
  recoverChoices,
  createAccount,
  applyToAccount,
  groupHome,
} from "./self-service.ts";
