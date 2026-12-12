exports.up = (pgm) => pgm.sql(`
ALTER TABLE events ADD COLUMN source text NOT NULL DEFAULT 'agent'
  CHECK (source IN ('agent', 'hub'));
ALTER TABLE events ALTER COLUMN agent_seq DROP NOT NULL;
ALTER TABLE events DROP CONSTRAINT events_agent_id_agent_seq_key;
CREATE UNIQUE INDEX events_agent_seq_unique_idx ON events (agent_id, agent_seq)
  WHERE source = 'agent';
`);

exports.down = (pgm) => pgm.sql(`
DELETE FROM events WHERE source = 'hub';
DROP INDEX events_agent_seq_unique_idx;
ALTER TABLE events ADD CONSTRAINT events_agent_id_agent_seq_key UNIQUE (agent_id, agent_seq);
ALTER TABLE events ALTER COLUMN agent_seq SET NOT NULL;
ALTER TABLE events DROP COLUMN source;
`);