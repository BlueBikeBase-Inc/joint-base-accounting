-- Creating this index first aborts the migration on ambiguous legacy parents.
CREATE UNIQUE INDEX one_parent_per_workspace ON line_group_bindings(w) WHERE ended_at IS NULL;
DROP INDEX line_one_active_workspace;
CREATE INDEX active_group_accounts ON line_group_bindings(g,w) WHERE ended_at IS NULL;
CREATE TABLE group_entries(g TEXT PRIMARY KEY,entry TEXT NOT NULL UNIQUE,since INTEGER NOT NULL,greeted INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO group_entries(g,entry,since) SELECT g,lower(hex(randomblob(16))),max(approved_at) FROM line_group_bindings WHERE ended_at IS NULL GROUP BY g;
CREATE TABLE group_challenges(id TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,user TEXT NOT NULL REFERENCES users,g TEXT NOT NULL REFERENCES group_entries,kind TEXT NOT NULL CHECK(kind IN ('CREATE','JOIN')),binding TEXT REFERENCES line_group_bindings,issued INTEGER NOT NULL,expires INTEGER NOT NULL,verified INTEGER,used INTEGER,CHECK((kind='JOIN')=(binding IS NOT NULL))) STRICT;
CREATE INDEX challenges_by_user ON group_challenges(user,issued);
CREATE TABLE creation_requests(id TEXT PRIMARY KEY REFERENCES group_challenges,user TEXT NOT NULL REFERENCES users,g TEXT NOT NULL REFERENCES group_entries,name TEXT NOT NULL,purpose TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('LIVE','TRIAL')),publish INTEGER NOT NULL CHECK(publish IN(0,1)),approved_by TEXT REFERENCES users,w TEXT UNIQUE REFERENCES workspaces) STRICT;
CREATE TABLE onboarding_names(binding TEXT PRIMARY KEY REFERENCES line_group_bindings,visible INTEGER NOT NULL CHECK(visible IN(0,1))) STRICT;
CREATE TABLE member_profiles(user TEXT PRIMARY KEY REFERENCES users,name TEXT NOT NULL) STRICT;
CREATE VIEW active_group_accounts_view AS SELECT b.*,ws.name account_name,e.entry,coalesce(n.visible,0) visible FROM line_group_bindings b JOIN workspace_directory ws ON ws.id=b.w JOIN group_entries e ON e.g=b.g LEFT JOIN onboarding_names n ON n.binding=b.id WHERE ws.enabled=1 AND b.ended_at IS NULL AND NOT EXISTS(SELECT 1 FROM line_group_departures d WHERE d.g=b.g AND d.last_leave>=b.approved_at);
CREATE TRIGGER binding_entry AFTER INSERT ON line_group_bindings WHEN NEW.ended_at IS NULL BEGIN
 INSERT INTO group_entries(g,entry,since) VALUES(NEW.g,lower(hex(randomblob(16))),NEW.approved_at) ON CONFLICT(g) DO NOTHING;
END;
CREATE TRIGGER invalidate_proof_on_leave AFTER INSERT ON line_group_departures BEGIN
 UPDATE group_challenges SET used=unixepoch() WHERE g=NEW.g AND issued*1000<=NEW.last_leave AND used IS NULL;
END;
CREATE TRIGGER invalidate_proof_on_new_leave AFTER UPDATE OF last_leave ON line_group_departures BEGIN
 UPDATE group_challenges SET used=unixepoch() WHERE g=NEW.g AND issued*1000<=NEW.last_leave AND used IS NULL;
END;
CREATE TABLE onboarding_limits(id INTEGER PRIMARY KEY CHECK(id=1),workspaces INTEGER NOT NULL CHECK(workspaces>=0),per_group INTEGER NOT NULL CHECK(per_group BETWEEN 0 AND 10),members INTEGER NOT NULL CHECK(members>=0),groups INTEGER NOT NULL CHECK(groups>=0)) STRICT;
-- Zero disables new issuance until the operator explicitly sets rollout capacity.
INSERT INTO onboarding_limits VALUES(1,0,0,0,0);
CREATE TABLE creation_group_labels(request TEXT PRIMARY KEY REFERENCES creation_requests,name TEXT NOT NULL) STRICT;
CREATE TRIGGER notify_owner_of_application AFTER INSERT ON outbox WHEN json_extract(NEW.event,'$.eventType')='member.joined' BEGIN
 INSERT OR IGNORE INTO deliveries SELECT NEW.id,n.destination,'LINE',lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),'PENDING' FROM notification_links n JOIN members m ON m.w=n.w AND m.id=n.member WHERE m.w=NEW.w AND n.enabled=1 AND m.role='OWNER' AND m.status='ACTIVE';
END;
CREATE TABLE confirm_targets(proof TEXT PRIMARY KEY REFERENCES group_challenges,request TEXT NOT NULL REFERENCES creation_requests) STRICT;
CREATE TABLE rollout_settings(id INTEGER PRIMARY KEY CHECK(id=1),representatives INTEGER NOT NULL CHECK(representatives IN(0,1)),version INTEGER NOT NULL) STRICT;
INSERT INTO rollout_settings VALUES(1,0,1);
CREATE TABLE rollout_changes(version INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES users,settings TEXT NOT NULL CHECK(json_valid(settings)),at INTEGER NOT NULL) STRICT;
CREATE TABLE group_greetings(receipt TEXT PRIMARY KEY,g TEXT NOT NULL REFERENCES group_entries) STRICT;
CREATE TRIGGER stop_pending_group_proofs AFTER UPDATE OF enabled ON workspace_settings WHEN NEW.enabled=0 BEGIN
 UPDATE group_challenges SET used=unixepoch() WHERE used IS NULL AND binding IN(SELECT id FROM line_group_bindings WHERE w=NEW.w);
END;
CREATE TRIGGER stop_legacy_group_proofs AFTER INSERT ON workspace_settings WHEN NEW.enabled=0 BEGIN
 UPDATE group_challenges SET used=unixepoch() WHERE used IS NULL AND binding IN(SELECT id FROM line_group_bindings WHERE w=NEW.w);
END;
