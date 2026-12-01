CREATE TABLE transfer_rules(w TEXT NOT NULL,fund TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),policy TEXT NOT NULL CHECK(json_valid(policy)),PRIMARY KEY(w,fund),FOREIGN KEY(w,fund) REFERENCES accounts) STRICT;
CREATE TABLE transfers(w TEXT NOT NULL,id TEXT NOT NULL,src TEXT NOT NULL,dst TEXT NOT NULL CHECK(src<>dst),amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),purpose TEXT NOT NULL,note TEXT NOT NULL,planned TEXT NOT NULL,requester TEXT NOT NULL,created TEXT NOT NULL,policy TEXT NOT NULL,version INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('PENDING','APPROVED','CANCELLED','REJECTED','EXECUTED')),reason TEXT,entry TEXT,PRIMARY KEY(w,id),FOREIGN KEY(w,src) REFERENCES accounts,FOREIGN KEY(w,dst) REFERENCES accounts,FOREIGN KEY(w,requester) REFERENCES members,FOREIGN KEY(w,entry) REFERENCES entries) STRICT;
CREATE TRIGGER transfer_immutable BEFORE UPDATE OF src,dst,amount,purpose,note,planned,requester,created,policy ON transfers BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE TABLE transfer_votes(w TEXT NOT NULL,t TEXT NOT NULL,m TEXT NOT NULL,decision TEXT NOT NULL CHECK(decision IN ('YES','NO')),at TEXT NOT NULL,PRIMARY KEY(w,t,m),FOREIGN KEY(w,t) REFERENCES transfers,FOREIGN KEY(w,m) REFERENCES members) STRICT;
CREATE INDEX transfer_funds ON transfers(w,src,status);
CREATE VIEW fund_reservations AS SELECT w,account,amount FROM reservations WHERE status='ACTIVE' UNION ALL SELECT w,src,amount FROM transfers WHERE status='APPROVED';
CREATE TRIGGER transfer_vote_no_update BEFORE UPDATE ON transfer_votes BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE TRIGGER transfer_vote_no_delete BEFORE DELETE ON transfer_votes BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE TRIGGER transfer_no_delete BEFORE DELETE ON transfers BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE TRIGGER transfer_terminal BEFORE UPDATE ON transfers WHEN OLD.status IN ('EXECUTED','CANCELLED','REJECTED') BEGIN SELECT RAISE(ABORT,'INVALID_STATE_TRANSITION'); END;
CREATE VIEW transfer_reserved_funds AS
 SELECT t.w,t.src,coalesce(b.balance,0)
 - (SELECT sum(amount) FROM fund_reservations r WHERE r.w=t.w AND r.account=t.src)
 - coalesce((SELECT sum(amount) FROM advances d WHERE d.w=t.w AND d.fund=t.src AND settled IS NULL),0) available
 FROM (SELECT DISTINCT w,src FROM transfers WHERE status='APPROVED') t
 LEFT JOIN balances b ON b.w=t.w AND b.account=t.src;
CREATE TRIGGER protect_transfer_from_legacy_purchase AFTER INSERT ON reservations
 WHEN NEW.status='ACTIVE' AND EXISTS(SELECT 1 FROM transfer_reserved_funds WHERE w=NEW.w AND src=NEW.account AND available<0)
 BEGIN SELECT RAISE(ABORT,'INSUFFICIENT_AVAILABLE_FUNDS'); END;
CREATE TRIGGER protect_transfer_from_legacy_reversal AFTER UPDATE OF status ON entries
 WHEN NEW.source='REVERSAL' AND NEW.status='POSTED' AND EXISTS(SELECT 1 FROM transfer_reserved_funds f JOIN lines l ON l.w=f.w AND l.account=f.src WHERE l.w=NEW.w AND l.e=NEW.id AND l.side='CREDIT' AND f.available<0)
 BEGIN SELECT RAISE(ABORT,'INSUFFICIENT_AVAILABLE_FUNDS'); END;
