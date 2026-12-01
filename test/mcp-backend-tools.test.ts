import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { BackendTools } from '../src/agent/tools/backend-tools.js';
import { encryptCredential } from '../src/llm-admin/provider-credentials.js';

test('database MCP profiles flow through the tool registry and isolate per-user Atomic bearer credentials', async () => {
  const previousKey = process.env.LLM_CREDENTIALS_ENCRYPTION_KEY;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.LLM_CREDENTIALS_ENCRYPTION_KEY = Buffer.alloc(32, 19).toString('base64');
  process.env.NODE_ENV = 'test';
  const authorization: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') { response.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString();
    if (!text) { response.writeHead(202).end(); return; }
    const body = JSON.parse(text) as { id?: number; method: string; params?: any };
    authorization.push(String(request.headers.authorization ?? ''));
    response.setHeader('mcp-session-id', 'profile-session');
    response.setHeader('content-type', 'application/json');
    if (body.method.startsWith('notifications/')) { response.writeHead(202).end(); return; }
    const result = body.method === 'initialize'
      ? { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'atomic-mock', version: '1' } }
      : body.method === 'tools/list'
        ? { tools: [{ name: 'lookup_customer', description: 'Customer lookup', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } }] }
        : body.method === 'tools/call'
          ? { content: [{ type: 'text', text: `customer:${body.params?.arguments?.key}` }], isError: false }
          : {};
    response.writeHead(200).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const access = encryptCredential('user-a-access-token');
  const profile = {
    tenantId: 'tenant-a', id: 'atomic', displayName: 'Atomic', baseUrl: `http://127.0.0.1:${address.port}/`,
    allowLocalHttp: true, privateNetworkAccess: false, privateDestinationAddresses: [], authStrategy: 'ATOMIC_COOKIE_REFRESH',
    enabled: true, mcpServerUrl: `http://127.0.0.1:${address.port}/mcp`, mcpTransport: 'STREAMABLE_HTTP', mcpAuthMode: 'PER_USER',
    mcpAllowedTools: ['lookup_customer'], mcpDiscoveredTools: [{ name: 'lookup_customer', description: 'Customer lookup', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } }],
    mcpConnectionStatus: 'CONNECTED', mcpLastDiscoveryAt: new Date(),
  };
  const credential = { id: 'credential-a', tenantId: 'tenant-a', userId: 'user-a', profileId: 'atomic', name: 'per-user', authStrategy: 'ATOMIC_COOKIE_REFRESH',
    accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv, accessTokenAuthTag: access.authTag,
    credentialVersion: 1, tokenExpiresAt: new Date(Date.now() + 3_600_000), authStatus: 'ACTIVE' };
  const db = {
    customToolConnectionProfile: { findMany: async () => [profile], findUnique: async () => profile },
    customTool: { findMany: async () => [] },
    customToolConnectionCredential: {
      findMany: async ({ where }: any) => where.userId === 'user-a' ? [{ profileId: 'atomic' }] : [],
      findUnique: async ({ where }: any) => where.id === credential.id || where.profileId_name_tenantId_userId?.userId === 'user-a' ? credential : null,
    },
    mcpToolExecution: { create: async () => ({}) },
  };
  const tools = new BackendTools(db as any);
  const userA = { userId: 'user-a', tenantId: 'tenant-a', authMethod: 'jwt' as const };
  const userB = { userId: 'user-b', tenantId: 'tenant-a', authMethod: 'jwt' as const };
  try {
    const catalog = await tools.catalog(userA);
    const mcpTool = catalog.find((tool) => tool.id.startsWith('mcp_'));
    assert.ok(mcpTool);
    assert.equal((await tools.catalog(userB)).some((tool) => tool.id === mcpTool.id), false);
    const result = await tools.execute({ id: mcpTool.id, args: { key: '42' } }, userA, undefined, undefined, { logicalRequestId: 'request-1' });
    assert.match(String(result), /customer:42/);
    assert.ok(authorization.length > 0 && authorization.every((value) => value === 'Bearer user-a-access-token'));
  } finally {
    await tools.onModuleDestroy();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (previousKey === undefined) delete process.env.LLM_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.LLM_CREDENTIALS_ENCRYPTION_KEY = previousKey;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
