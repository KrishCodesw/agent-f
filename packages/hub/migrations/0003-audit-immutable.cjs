exports.up = (pgm) => pgm.sql(`
CREATE FUNCTION audit_no_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log rows cannot change';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_no_update();
`);
exports.down = (pgm) => pgm.sql(`DROP TRIGGER IF EXISTS audit_no_update ON audit_log; DROP FUNCTION IF EXISTS audit_no_update();`);
