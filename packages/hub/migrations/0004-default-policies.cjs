exports.up = (pgm) => pgm.sql(`
INSERT INTO policies (tool_pattern, decision, priority) VALUES
  ('Read', 'allow', 10), ('Glob', 'allow', 10), ('Grep', 'allow', 10),
  ('read', 'allow', 10), ('glob', 'allow', 10), ('grep', 'allow', 10), ('list', 'allow', 10),
  ('WebFetch', 'ask', 20), ('WebSearch', 'ask', 20), ('webfetch', 'ask', 20),
  ('Bash', 'ask', 30), ('Write', 'ask', 30), ('Edit', 'ask', 30),
  ('bash', 'ask', 30), ('write', 'ask', 30), ('edit', 'ask', 30),
  ('mcp__agent-hub__*', 'allow', 5);
`);
exports.down = (pgm) => pgm.sql(`DELETE FROM policies WHERE agent_id IS NULL AND tool_pattern IN ('Read','Glob','Grep','read','glob','grep','list','WebFetch','WebSearch','webfetch','Bash','Write','Edit','bash','write','edit','mcp__agent-hub__*');`);
