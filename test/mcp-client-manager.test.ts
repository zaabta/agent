import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { McpClientManager } from '../src/agent/tools/mcp-client-manager.js';

test('MCP client discovers tools, checks health, and invokes them with profile auth', async () => {
  const authorizedHeaders: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') { response.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) { response.writeHead(202).end(); return; }
    const body = JSON.parse(raw) as { id?: number; method: string; params?: any };
    authorizedHeaders.push(String(request.headers.authorization ?? ''));
    response.setHeader('mcp-session-id', 'integration-session');
    response.setHeader('content-type', 'application/json');
    if (body.method.startsWith('notifications/')) { response.writeHead(202).end(); return; }
    let result: unknown;
    if (body.method === 'initialize') result = { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } };
    else if (body.method === 'ping') result = {};
    else if (body.method === 'tools/list') result = { tools: [{ name: 'lookup', description: 'Look up a record', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } }] };
    else if (body.method === 'tools/call') result = { content: [{ type: 'text', text: `value:${body.params?.arguments?.key}` }], isError: false };
    else { response.writeHead(404).end(); return; }
    response.writeHead(200).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const manager = new McpClientManager();
  const connection = { key: 'tenant:profile:user', url: new URL(`http://127.0.0.1:${address.port}/mcp`), authorization: 'Bearer test-token' };
  try {
    const discovered = await manager.discover(connection);
    assert.equal(discovered[0]?.name, 'lookup');
    assert.equal(await manager.health(connection), true);
    const result = await manager.execute(connection, 'lookup', { key: 'alpha' });
    assert.equal((result.content as Array<{text:string}>)[0]?.text, 'value:alpha');
    assert.ok(authorizedHeaders.length >= 4);
    assert.ok(authorizedHeaders.every((value) => value === 'Bearer test-token'));
  } finally {
    await manager.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('MCP client times out a stalled request, drops the session, and reconnects on the next check', async () => {
  let initializations = 0;
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') { response.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString();
    if (!raw) { response.writeHead(202).end(); return; }
    const body = JSON.parse(raw) as { id?: number; method: string; params?: any };
    const answer = () => {
      response.setHeader('mcp-session-id', 'timeout-session');
      response.setHeader('content-type', 'application/json');
      if (body.method.startsWith('notifications/')) { response.writeHead(202).end(); return; }
      let result: unknown = {};
      if (body.method === 'initialize') { initializations++; result = { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'slow', version: '1' } }; }
      if (body.method === 'tools/list') result = { tools: [{ name: 'slow', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
      if (body.method === 'tools/call') result = { content: [{ type: 'text', text: 'done' }], isError: false };
      response.writeHead(200).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    };
    if (body.method === 'tools/call') setTimeout(answer, 1200);
    else answer();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const manager = new McpClientManager();
  const serverConfig = { key: 'tenant:slow:user', url: new URL(`http://127.0.0.1:${address.port}/mcp`), timeoutMs: 1000 };
  try {
    await assert.rejects(manager.execute(serverConfig, 'slow', {}));
    assert.equal(await manager.health({ ...serverConfig, timeoutMs: 5000 }), true);
    assert.ok(initializations >= 2);
  } finally {
    await manager.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
