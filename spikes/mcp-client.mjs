import { URL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ListToolsResultSchema, CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

const MCP_URL = process.env.MCP_URL || 'http://127.0.0.1:41102/mcp';
const TOKEN = process.env.MCP_TOKEN || 'spike-test-token';

const client = new Client({ name: 'spike-client', version: '1.0.0' });
const methodsCalled = [];

const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
  requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
});

async function request(method, params, resultSchema) {
  methodsCalled.push(method);
  return client.request({ method, params }, resultSchema);
}

async function main() {
  await client.connect(transport);
  console.log('connected. serverCapabilities:', JSON.stringify(client.getServerCapabilities()));

  const listed = await request('tools/list', {}, ListToolsResultSchema);
  const tools = listed.tools || [];
  console.log('tools/list ->', tools.map((t) => t.name));

  const t0 = Date.now();
  const result = await request('tools/call', {
    name: 'wait_five_seconds',
    arguments: {},
  }, CallToolResultSchema);
  const elapsed = Date.now() - t0;
  console.log('tools/call wait_five_seconds ->', JSON.stringify(result).slice(0, 200));
  console.log('elapsed_ms:', elapsed, '(expect ~5000)');

  await new Promise((r) => setTimeout(r, 500));
  console.log('methodsCalled:', methodsCalled);
  await client.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('CLIENT ERROR:', e.message);
  process.exit(1);
});
