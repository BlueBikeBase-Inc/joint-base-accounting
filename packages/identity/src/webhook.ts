import { stmt, type Store } from "../../contracts/src/index.ts";
import { requireThat, string } from "../../shared-kernel/src/index.ts";
export async function verifySignature(
  bytes: ArrayBuffer,
  signature: string | null,
  secret: string,
) {
  requireThat(secret, "POLICY_UNCONFIGURED");
  requireThat(signature, "PERMISSION_DENIED");
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  requireThat(/^[A-Za-z0-9+/]{43}=$/.test(signature), "PERMISSION_DENIED");
  const valid = await crypto.subtle.verify(
    "HMAC",
    k,
    Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)),
    bytes,
  );
  requireThat(valid, "PERMISSION_DENIED");
}
export async function webhook(
  db: Store,
  bytes: ArrayBuffer,
  signature: string | null,
  secret: string,
) {
  await verifySignature(bytes, signature, secret);
  let b;
  try {
    b = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    requireThat(false);
  }
  requireThat(Array.isArray(b?.events) && b.events.length <= 100);
  const plan = b.events.map((e: { webhookEventId?: unknown }) =>
    stmt(
      "INSERT INTO processed_events VALUES('line',?,?) ON CONFLICT DO NOTHING",
      string(e?.webhookEventId),
      new Date().toISOString(),
    ),
  );
  if (plan.length) await db.commit(plan);
}
