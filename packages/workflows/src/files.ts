import {
  stmt,
  guard,
  type Actor,
  type Store,
} from "../../contracts/src/index.ts";
import { authorize, readGate } from "../../identity/src/index.ts";
import { digest, requireThat, string } from "../../shared-kernel/src/index.ts";
import { enqueue, recipients } from "../../notification/src/index.ts";
import { record } from "../../audit/src/index.ts";
import { stage, finalize, type Bucket } from "../../evidence/src/index.ts";
export async function upload(
  db: Store,
  bucket: Bucket,
  a: Actor,
  key: string,
  bytes: ArrayBuffer,
  requestId: string,
  scan?: (bytes: ArrayBuffer, mime: string) => Promise<boolean>,
  quota = { bytes: 1073741824, files: 10000, hourly: 100 },
) {
  await db.commit([authorize(a)]);
  string(key);
  requireThat(
    key.length <= 128 &&
      bytes.byteLength > 8 &&
      bytes.byteLength <= 5 * 1024 * 1024,
  );
  const h = new Uint8Array(bytes);
  let mime = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => h[i] === v)
    ? "image/png"
    : h[0] === 255 && h[1] === 216 && h[2] === 255
      ? "image/jpeg"
      : "";
  if (!mime) {
    const prefix = new TextDecoder()
      .decode(h.slice(0, 128))
      .replace(/^\uFEFF/, "");
    if (prefix.startsWith("%PDF-")) mime = "application/pdf";
    else if (
      prefix.startsWith("externalId,occurredAt,amount,currency,merchant")
    )
      mime = "text/csv";
  }
  requireThat(mime);
  if (mime === "application/pdf") {
    requireThat(scan, "POLICY_UNCONFIGURED");
  }
  if (scan) requireThat(await scan(bytes, mime), "INVALID_INPUT");
  const sha = await digest(bytes),
    id = await digest(JSON.stringify([a.workspace, a.member, "upload", key])),
    objectKey = "receipts/" + id + "/" + sha,
    at = new Date().toISOString();
  const read = () =>
    db.one<{ sha: string; status: string }>(
      stmt(
        "SELECT sha,status FROM evidence WHERE w=? AND id=?",
        a.workspace,
        id,
      ),
    );
  // The intent is durable before object storage is touched. Retries share identical bytes and key.
  await db.commit([
    authorize(a),
    guard(
      "EXISTS(SELECT 1 FROM evidence WHERE w=? AND id=?) OR (SELECT coalesce(sum(size),0)+?<=? AND count(*)<? AND count(*) FILTER(WHERE unixepoch(created)>unixepoch()-3600)<? FROM evidence WHERE w=? AND status!='QUARANTINE')",
      [
        a.workspace,
        id,
        bytes.byteLength,
        quota.bytes,
        quota.files,
        quota.hourly,
        a.workspace,
      ],
      "RATE_LIMITED",
    ),
    stage(a, id, objectKey, sha, mime, bytes.byteLength, at),
  ]);
  const row = await read();
  requireThat(row?.sha === sha, "IDEMPOTENCY_CONFLICT");
  if (row.status === "FINAL") return { id, version: 1 };
  requireThat(row.status === "STAGING", "INVALID_STATE_TRANSITION");
  await bucket.put(objectKey, bytes);
  try {
    const event = {
      eventId: crypto.randomUUID(),
      eventType: "evidence.uploaded",
      schemaVersion: 1,
      workspaceId: a.workspace,
      aggregateId: id,
      aggregateVersion: 1,
      occurredAt: at,
      correlationId: requestId,
      payload: {},
    };
    await db.commit([
      authorize(a),
      ...finalize(a, id, sha),
      record(
        a,
        crypto.randomUUID(),
        "evidence.uploaded",
        id,
        1,
        "{}",
        requestId,
        at,
      ),
      enqueue(event),
      recipients(event.eventId, a.workspace),
    ]);
  } catch (error) {
    await db.commit([authorize(a)]);
    if ((await read())?.status !== "FINAL") throw error;
  }
  return { id, version: 1 };
}
export async function download(
  db: Store,
  bucket: Bucket,
  a: Actor,
  id: string,
) {
  const gate = readGate(a);
  const f = await db.one<{ object_key: string; mime: string }>(
    stmt(
      "SELECT object_key,mime FROM evidence WHERE w=? AND id=? AND actor=? AND status='FINAL' AND " +
        gate.sql,
      a.workspace,
      id,
      a.member,
      ...gate.args,
    ),
  );
  requireThat(f, "RESOURCE_NOT_FOUND");
  const obj = await bucket.get(f.object_key);
  requireThat(obj, "RESOURCE_NOT_FOUND");
  await db.commit([authorize(a)]);
  return new Response(obj.body, {
    headers: {
      "content-type": f.mime,
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
