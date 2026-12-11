exports.up = (pgm) => pgm.sql(`
ALTER TABLE messages ADD COLUMN delivered_at timestamptz;
CREATE INDEX messages_undelivered_idx ON messages (agent_id)
  WHERE delivered_at IS NULL AND direction = 'operator_to_agent';
`);
exports.down = (pgm) => pgm.sql(`DROP INDEX IF EXISTS messages_undelivered_idx; ALTER TABLE messages DROP COLUMN IF EXISTS delivered_at;`);
