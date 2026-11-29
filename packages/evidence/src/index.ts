import { stmt, guard, type Actor } from "../../contracts/src/index.ts";
import { string, requireThat } from "../../shared-kernel/src/index.ts";
export function links(
  a: Actor,
  entry: string,
  value: unknown,
  required: boolean,
) {
  requireThat(Array.isArray(value));
  requireThat(!required || value.length > 0, "EVIDENCE_REQUIRED");
  requireThat(new Set(value).size === value.length);
  return value.flatMap((v) => {
    const id = string(v);
    return [
      guard(
        "EXISTS(SELECT 1 FROM evidence WHERE w=? AND id=? AND actor=? AND status='FINAL')",
        [a.workspace, id, a.member],
        "EVIDENCE_REQUIRED",
      ),
      stmt("INSERT INTO evidence_links VALUES(?,?,?)", a.workspace, entry, id),
    ];
  });
}
export interface Bucket {
  put(key: string, data: ArrayBuffer): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream } | null>;
  delete(key: string): Promise<void>;
}
export function parsed(
  a: Actor,
  id: string,
  data: Record<string, unknown>,
  at: string,
) {
  const confidence = data.confidence;
  requireThat(
    typeof confidence === "number" && confidence >= 0 && confidence <= 1,
  );
  requireThat(
    data.fields &&
      typeof data.fields === "object" &&
      !Array.isArray(data.fields),
  );
  return [
    guard(
      "EXISTS(SELECT 1 FROM evidence WHERE w=? AND id=? AND actor=? AND status='FINAL')",
      [a.workspace, id, a.member],
      "PERMISSION_DENIED",
    ),
    stmt(
      "INSERT INTO parsed_evidence SELECT ?,?,coalesce(max(revision),0)+1,?,?,? FROM parsed_evidence WHERE w=? AND file=?",
      a.workspace,
      id,
      string(data.parser),
      JSON.stringify({ confidence, fields: data.fields }),
      at,
      a.workspace,
      id,
    ),
  ];
}

export function stage(
  a: Actor,
  id: string,
  key: string,
  sha: string,
  mime: string,
  size: number,
  at: string,
) {
  return stmt(
    "INSERT INTO evidence VALUES(?,?,?,?,?,?,?,?, 'STAGING') ON CONFLICT(w,id) DO NOTHING",
    a.workspace,
    id,
    key,
    sha,
    mime,
    size,
    a.member,
    at,
  );
}
export function finalize(a: Actor, id: string, sha: string) {
  return [
    stmt(
      "UPDATE evidence SET status='FINAL' WHERE w=? AND id=? AND sha=? AND status='STAGING'",
      a.workspace,
      id,
      sha,
    ),
    guard("changes()=1", [], "VERSION_CONFLICT"),
  ];
}
export function quarantineExpired() {
  return stmt(
    "UPDATE evidence SET status='QUARANTINE' WHERE status='STAGING' AND datetime(created)<datetime('now','-1 day')",
  );
}
