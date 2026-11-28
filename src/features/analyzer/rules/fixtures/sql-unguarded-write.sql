-- AN-18 s2 fixture for bugpilot/sql/unguarded-write
-- Hit lines carry ruleid:; every benign line the rule must stay quiet on carries ok:.

DELETE FROM audit_events;  -- ruleid: bugpilot/sql/unguarded-write

UPDATE accounts SET balance = 0;  -- ruleid: bugpilot/sql/unguarded-write

-- A WHERE that lives only inside a subquery does not guard the outer statement.
UPDATE accounts SET total = (SELECT SUM(amount) FROM orders WHERE orders.account_id = accounts.id);  -- ruleid: bugpilot/sql/unguarded-write

-- Benign: the WHERE is on the following line and still guards this same statement.
DELETE FROM sessions  -- ok: bugpilot/sql/unguarded-write
WHERE expires_at < NOW();

-- Benign: WHERE on the same line.
UPDATE accounts SET balance = 1 WHERE id = 7;  -- ok: bugpilot/sql/unguarded-write

-- Benign: a row-lock clause, not a write verb.
SELECT id FROM jobs FOR UPDATE;  -- ok: bugpilot/sql/unguarded-write

-- Benign: an upsert conflict action, not a bare write statement.
INSERT INTO counters (id, n) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET n = counters.n + 1;  -- ok: bugpilot/sql/unguarded-write

-- Benign: the words appear only inside a string literal, which is not code.
SELECT 'DELETE FROM accounts WHERE id = 1' AS sample_text;  -- ok: bugpilot/sql/unguarded-write

-- Benign: a CTE whose WHERE is inside the WITH clause; reported statements begin with the verb.
WITH recent AS (SELECT id FROM orders WHERE created_at > NOW())
DELETE FROM staging;  -- ok: bugpilot/sql/unguarded-write