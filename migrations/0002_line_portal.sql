CREATE TABLE line_group_bindings(id TEXT PRIMARY KEY NOT NULL,g TEXT NOT NULL,w TEXT NOT NULL REFERENCES workspaces,approved_by TEXT NOT NULL,approved_at INTEGER NOT NULL,ended_at INTEGER,ended_by TEXT,version INTEGER NOT NULL DEFAULT 1,FOREIGN KEY(w,approved_by) REFERENCES members,FOREIGN KEY(w,ended_by) REFERENCES members) STRICT;
CREATE UNIQUE INDEX line_one_active_workspace ON line_group_bindings(g) WHERE ended_at IS NULL;
CREATE INDEX line_workspace_groups ON line_group_bindings(w,ended_at);
CREATE TABLE line_group_policies(binding TEXT PRIMARY KEY NOT NULL REFERENCES line_group_bindings,scopes TEXT NOT NULL DEFAULT '[]' CHECK(json_type(scopes)='array'),topics TEXT NOT NULL DEFAULT '[]' CHECK(json_type(topics)='array')) STRICT;
CREATE TABLE line_group_observations(g TEXT NOT NULL,user TEXT NOT NULL REFERENCES users,observed INTEGER NOT NULL,PRIMARY KEY(g,user)) STRICT;
CREATE TABLE line_webhook_events(id TEXT PRIMARY KEY NOT NULL,attempt TEXT NOT NULL,rate_key TEXT NOT NULL,received INTEGER NOT NULL,outcome TEXT NOT NULL,correlation TEXT NOT NULL) STRICT;
CREATE INDEX line_rate_window ON line_webhook_events(rate_key,received);
CREATE TABLE line_group_deliveries(event TEXT NOT NULL REFERENCES outbox,binding TEXT NOT NULL REFERENCES line_group_bindings,retry_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'PENDING',PRIMARY KEY(event,binding)) STRICT;
CREATE TRIGGER line_group_snapshot AFTER INSERT ON outbox BEGIN
 INSERT INTO line_group_deliveries(event,binding,retry_key)
 SELECT NEW.id,b.id,lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))
 FROM line_group_bindings b JOIN line_group_policies p ON p.binding=b.id
 WHERE b.w=NEW.w AND b.ended_at IS NULL AND EXISTS(SELECT 1 FROM json_each(p.topics) WHERE value=json_extract(NEW.event,'$.eventType'))
 AND (json_extract(NEW.event,'$.eventType')!='account.reconciled' OR EXISTS(SELECT 1 FROM reconciliation_runs r WHERE r.w=NEW.w AND r.id=json_extract(NEW.event,'$.aggregateId') AND r.difference!=0));
END;
CREATE TABLE line_group_departures(g TEXT PRIMARY KEY NOT NULL,last_leave INTEGER NOT NULL) STRICT;
CREATE TRIGGER line_policy_retract AFTER UPDATE OF topics ON line_group_policies BEGIN
 UPDATE line_group_deliveries SET status='CANCELLED' WHERE binding=NEW.binding AND status='PENDING' AND NOT EXISTS(SELECT 1 FROM outbox o,json_each(NEW.topics) t WHERE o.id=line_group_deliveries.event AND t.value=json_extract(o.event,'$.eventType'));
END;
CREATE TRIGGER line_binding_retract AFTER UPDATE OF ended_at ON line_group_bindings WHEN NEW.ended_at IS NOT NULL BEGIN
 UPDATE line_group_deliveries SET status='CANCELLED' WHERE binding=NEW.id AND status='PENDING';
END;
