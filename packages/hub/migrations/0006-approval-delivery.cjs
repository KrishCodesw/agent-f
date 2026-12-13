exports.up = (pgm) => pgm.sql(`
ALTER TABLE approvals ADD COLUMN decision_command_id uuid;
ALTER TABLE approvals ADD COLUMN decision_delivered_at timestamptz;
CREATE INDEX approvals_undelivered_idx
  ON approvals (agent_id, requested_at)
  WHERE state <> 'pending' AND decision_delivered_at IS NULL;
`);
