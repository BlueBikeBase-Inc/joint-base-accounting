import { stmt, type Actor } from "../../contracts/src/index.ts";
export function record(
  a: Actor,
  id: string,
  action: string,
  target: string,
  version: number,
  detail: string,
  request: string,
  at: string,
) {
  return stmt(
    "INSERT INTO audit VALUES(?,?,?,?,?,?,?,?,?)",
    a.workspace,
    id,
    a.member,
    action,
    target,
    version,
    detail,
    request,
    at,
  );
}
