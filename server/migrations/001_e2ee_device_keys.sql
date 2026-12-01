BEGIN;

SELECT pg_advisory_xact_lock(hashtext('nexus.e2ee_device_keys.schema'));

CREATE TABLE IF NOT EXISTS e2ee_device_keys (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id UUID NOT NULL,
  public_key JSONB NOT NULL,
  PRIMARY KEY (user_id, device_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS e2ee_device_keys_device_id_unique ON e2ee_device_keys (device_id);

COMMIT;
