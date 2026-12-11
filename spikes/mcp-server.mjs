import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const TOKEN = process.env.MCP_TOKEN || 'spike-test-token';
const PORT = Number(process.env.PORT || 41101);

function makeMcpServer() {
  const s = new McpServer({ name: 'spike-mcp', version: '1.0.0' });
  s.registerTool('wait_five_seconds', {
    description: 'Waits 5 seconds, then returns ok.',
    inputSchema: z.object({}),
  }, async () => {
    await new Promise((r) => setTimeout(r, 5000));
    return { content: [{ type: 'text', text: 'ok' }] };
  });
  return s;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      let parsed = undefined;
      if (raw.trim()) {
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
      }
      resolve(parsed);
    });
    req.on('error', () => resolve(undefined));
  });
}

const server = createServer(async (req, res) => {
  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${TOKEN}`) {
    res.statusCode = 401;
    res.setHeader('content-type', 'text/plain');
    res.end('unauthorized');
    return;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/mcp') {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/plain');
    res.end('not found');
    return;
  }
  const mcpServer = makeMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res);
    res.on('close', () => {
      transport.close();
      mcpServer.close();
    });
  } catch (e) {
    console.error('mcp error:', e.message);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('error');
    }
  }
});

server.listen(PORT, () => {
  console.log(`MCP spike server listening on http://127.0.0.1:${PORT}/mcp`);
  console.log(`bearer token: ${TOKEN}`);
});
