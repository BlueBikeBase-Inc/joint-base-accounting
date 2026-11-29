import { stmt, type EventEnvelope } from "../../contracts/src/index.ts";
export function enqueue(e: EventEnvelope<unknown>) {
  return stmt(
    "INSERT INTO outbox(id,w,event) VALUES(?,?,?)",
    e.eventId,
    e.workspaceId,
    JSON.stringify(e),
  );
}
export function recipients(eventId: string, w: string) {
  return stmt(
    "INSERT INTO deliveries SELECT ?,n.destination,'LINE',lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),'PENDING' FROM notification_links n JOIN members m ON n.w=m.w AND m.id=n.member WHERE n.w=? AND n.enabled=1 AND m.status='ACTIVE' AND EXISTS(SELECT 1 FROM outbox WHERE id=?)",
    eventId,
    w,
    eventId,
  );
}
export function approvedEvent(e: EventEnvelope<unknown>) {
  return stmt(
    "INSERT INTO outbox(id,w,event) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM purchases WHERE w=? AND id=? AND status='APPROVED')",
    e.eventId,
    e.workspaceId,
    JSON.stringify(e),
    e.workspaceId,
    e.aggregateId,
  );
}

export function dispatched(id: string) {
  return stmt("UPDATE outbox SET sent=1 WHERE id=?", id);
}
export function delivered(event: string, recipient: string) {
  return stmt(
    "UPDATE deliveries SET status='SENT' WHERE event=? AND recipient=? AND channel='LINE'",
    event,
    recipient,
  );
}
export { groupNotifications } from "./groups.ts";
