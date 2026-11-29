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
  if (op === "bind") {
    const group = string(b.groupId);
    return {
      version: 1,
      plan: [
        guard(
          "EXISTS(SELECT 1 FROM line_group_observations o JOIN members m ON m.user=o.user WHERE m.w=? AND m.id=? AND o.g=? AND o.observed>=(unixepoch()-600)*1000)",
          [a.workspace, a.member, group],
          "PERMISSION_DENIED",
        ),
        guard(
          "NOT EXISTS(SELECT 1 FROM line_group_bindings WHERE g=? AND ended_at IS NULL)",
          [group],
          "VERSION_CONFLICT",
        ),
        stmt(
          "INSERT INTO line_group_bindings(id,g,w,approved_by,approved_at) VALUES(?,?,?,?,?)",
          id,
          group,
          a.workspace,
          a.member,
          Date.now(),
        ),
        stmt("INSERT INTO line_group_policies(binding) VALUES(?)", id),
      ],
    };
  }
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
  return { plan, version: v + 1 };
}
