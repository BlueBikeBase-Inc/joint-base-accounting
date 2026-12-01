CREATE TABLE platform_admins(user TEXT PRIMARY KEY REFERENCES users) STRICT;
CREATE TABLE workspace_settings(w TEXT PRIMARY KEY REFERENCES workspaces,mode TEXT NOT NULL CHECK(mode IN ('TRIAL','LIVE','UNCLASSIFIED')),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),version INTEGER NOT NULL,created TEXT) STRICT;
CREATE TABLE platform_requests(actor TEXT NOT NULL REFERENCES users,key TEXT NOT NULL,hash TEXT NOT NULL,w TEXT NOT NULL REFERENCES workspaces,version INTEGER NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(actor,key)) STRICT;
CREATE TABLE access_codes(id TEXT PRIMARY KEY,hash TEXT NOT NULL UNIQUE,w TEXT NOT NULL,issuer TEXT NOT NULL,issued_by TEXT NOT NULL REFERENCES users,kind TEXT NOT NULL CHECK(kind IN ('LINK','INVITE')),state TEXT NOT NULL CHECK(state IN ('ISSUED','RECEIVED','USED','CANCELLED','INVALID','EXPIRED')),created INTEGER NOT NULL,expires INTEGER NOT NULL,g TEXT,received INTEGER,name TEXT,FOREIGN KEY(w,issuer) REFERENCES members) STRICT;
CREATE INDEX access_code_issuer ON access_codes(w,issuer,created);
CREATE TABLE group_names(binding TEXT PRIMARY KEY REFERENCES line_group_bindings(id),name TEXT NOT NULL) STRICT;
CREATE VIEW workspace_directory AS SELECT w.id,w.name,coalesce(s.mode,'UNCLASSIFIED') mode,coalesce(s.enabled,1) enabled,coalesce(s.version,0) version,s.created FROM workspaces w LEFT JOIN workspace_settings s ON s.w=w.id;
CREATE TABLE held_deliveries(event TEXT PRIMARY KEY REFERENCES outbox) STRICT;
CREATE TRIGGER workspace_disabled AFTER UPDATE OF enabled ON workspace_settings WHEN NEW.enabled=0 BEGIN
 UPDATE access_codes SET state='INVALID' WHERE w=NEW.w AND state IN ('RECEIVED','ISSUED');
 INSERT OR IGNORE INTO held_deliveries SELECT DISTINCT d.event FROM deliveries d JOIN outbox o ON o.id=d.event WHERE o.w=NEW.w AND d.status='PENDING';
 UPDATE line_group_deliveries SET status='CANCELLED' WHERE status='PENDING' AND binding IN (SELECT id FROM line_group_bindings WHERE w=NEW.w);
END;
CREATE TRIGGER workspace_disabled_first AFTER INSERT ON workspace_settings WHEN NEW.enabled=0 BEGIN
 UPDATE access_codes SET state='INVALID' WHERE w=NEW.w AND state IN ('RECEIVED','ISSUED');
 INSERT OR IGNORE INTO held_deliveries SELECT DISTINCT d.event FROM deliveries d JOIN outbox o ON o.id=d.event WHERE o.w=NEW.w AND d.status='PENDING';
 UPDATE line_group_deliveries SET status='CANCELLED' WHERE status='PENDING' AND binding IN (SELECT id FROM line_group_bindings WHERE w=NEW.w);
END;
CREATE TRIGGER owner_codes_revoked AFTER UPDATE OF role,status,user ON members WHEN OLD.user!=NEW.user OR NEW.role!='OWNER' OR NEW.status!='ACTIVE' BEGIN UPDATE access_codes SET state='INVALID' WHERE w=NEW.w AND issuer=NEW.id AND state IN ('ISSUED','RECEIVED'); END;
CREATE INDEX webhook_received ON line_webhook_events(received);
CREATE TRIGGER guard_RATE_LIMITED BEFORE INSERT ON checks WHEN NEW.ok=0 AND NEW.code='RATE_LIMITED' BEGIN SELECT RAISE(ABORT,'RATE_LIMITED'); END;
CREATE TABLE webhook_budgets(scope TEXT PRIMARY KEY,minute INTEGER NOT NULL,used INTEGER NOT NULL) STRICT;
CREATE TABLE code_issues(w TEXT NOT NULL,m TEXT NOT NULL,key TEXT NOT NULL,id TEXT NOT NULL REFERENCES access_codes,PRIMARY KEY(w,m,key)) STRICT;
CREATE TRIGGER platform_audit_update BEFORE UPDATE ON platform_requests BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE TRIGGER platform_audit_delete BEFORE DELETE ON platform_requests BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE INDEX audit_business_target ON audit(w,target,action);
