-- Push retries: a notification is stored as 'pending' when it comes due and becomes 'sent' once a device
-- got it. Pending rows are retried every hourly run for 24 h after they were due, then marked 'expired'.
ALTER TABLE push_log ADD COLUMN status TEXT NOT NULL DEFAULT 'sent';   -- 'sent' | 'pending' | 'expired'
ALTER TABLE push_log ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE push_log ADD COLUMN last_error_at TEXT;
ALTER TABLE push_log ADD COLUMN payload TEXT;                           -- JSON {title, body, url}; cleared when sent
ALTER TABLE push_log ADD COLUMN due_at TEXT;
CREATE INDEX push_log_pending ON push_log(status, due_at);
