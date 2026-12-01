BEGIN;

SELECT pg_advisory_xact_lock(hashtext('nexus.messages.client_message_id.schema'));

ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_message_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS messages_client_operation_unique
  ON messages (author_id, room_id, client_message_id);

COMMIT;
