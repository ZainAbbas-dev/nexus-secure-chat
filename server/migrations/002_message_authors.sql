BEGIN;

SELECT pg_advisory_xact_lock(hashtext('nexus.messages.author_id.schema'));

ALTER TABLE messages ADD COLUMN IF NOT EXISTS author_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

COMMIT;
