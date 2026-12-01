import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  CustomToolError,
  customToolEndpoint,
  executeHttpTool,
  jsonSchema,
  normalizeCustomToolOutput,
  safeToolPath,
  resolvePrivateDestination,
  resolvedAddressesAllowed,
  validateCustomToolEndpoint,
} from '../src/agent/tools/custom-http-tool.js';

const inputSchema = {
  type: 'object',
  properties: { email: { type: 'string', maxLength: 100 } },
  required: ['email'],
  additionalProperties: false,
};
const outputSchema = {
  type: 'object',
  properties: { id: { type: 'string' }, name: { type: 'string' } },
  required: ['id', 'name'],
  additionalProperties: false,
};

test('custom HTTP schemas and paths reject unsupported or escape values', () => {
  assert.throws(() =>
    jsonSchema({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: { $ref: 'http://example.invalid/schema' },
    }),
  );
  assert.throws(() => safeToolPath(new URL('https://api.example.com/v1'), '/../admin'));
  assert.throws(() => safeToolPath(new URL('https://api.example.com/v1'), '//evil.example.com/path'));
  assert.deepEqual(jsonSchema(inputSchema).parse({ email: 'a@example.com' }), { email: 'a@example.com' });
  assert.throws(() => jsonSchema(inputSchema).parse({ email: 'a@example.com', extra: 'blocked' }));
});

test('public connection profiles reject loopback DNS results before making a request', async () => {
  await assert.rejects(
    executeHttpTool({
      profile: {
        baseUrl: new URL('http://localhost/v1'),
        allowedHosts: ['localhost'],
        trustedInternal: false,
      },
      path: '/contacts',
      queryMappings: {},
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema,
      args: {},
      timeoutMs: 1000,
      maxResponseBytes: 1000,
    }),
    (error: unknown) => error instanceof CustomToolError && error.category === 'ADDRESS_NOT_ALLOWED',
  );
});

test('full endpoints require HTTPS, reject credentials, query strings, and escaped paths', () => {
  const target = customToolEndpoint('https://api.example.com/v1/weather');
  assert.equal(target.endpoint, 'https://api.example.com/v1/weather');
  assert.equal(target.path, '/v1/weather');
  assert.throws(() => customToolEndpoint('http://api.example.com/weather'), /INVALID_ENDPOINT/);
  assert.throws(() => customToolEndpoint('https://user:pass@api.example.com/weather'), /INVALID_ENDPOINT/);
  assert.throws(() => customToolEndpoint('https://api.example.com/weather?token=x'), /INVALID_ENDPOINT/);
  assert.throws(() => customToolEndpoint('https://api.example.com/v1/../admin'), /INVALID_ENDPOINT/);
  assert.throws(() => customToolEndpoint('https://metadata.google.internal/latest'), /INVALID_ENDPOINT/);
});

test('endpoint DNS validation rejects any private answer, mapped metadata IP, and NAT64', async () => {
  await assert.rejects(
    validateCustomToolEndpoint('https://api.example.com/weather', async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.4', family: 4 },
    ]),
    /ADDRESS_NOT_ALLOWED/,
  );
  await assert.rejects(
    validateCustomToolEndpoint('https://169.254.169.254/latest', async () => []),
    /ADDRESS_NOT_ALLOWED/,
  );
  await assert.rejects(
    validateCustomToolEndpoint('https://[::ffff:169.254.169.254]/latest', async () => []),
    /ADDRESS_NOT_ALLOWED/,
  );
  await assert.rejects(
    validateCustomToolEndpoint('https://[64:ff9b::a9fe:a9fe]/latest', async () => []),
    /ADDRESS_NOT_ALLOWED/,
  );
  const allowed = await validateCustomToolEndpoint('https://api.example.com/weather', async () => [
    { address: '8.8.8.8', family: 4 },
  ]);
  assert.equal(allowed.endpoint, 'https://api.example.com/weather');
});

test('private profile resolution requires a database approval and allows only exact pinned addresses', async () => {
  const url = 'https://stagingatomic.ictasnukleer.com.tr/';
  const approval = { hostname: 'stagingatomic.ictasnukleer.com.tr', port: 443, addresses: ['172.22.3.203'] };
  let lookupCount = 0;
  await assert.rejects(validateCustomToolEndpoint(url, async () => {
    lookupCount++;
    return [{ address: '172.22.3.203', family: 4 }];
  }, { privateNetworkAccess: true }), /PRIVATE_DESTINATION_NOT_APPROVED/);
  assert.equal(lookupCount, 0, 'reject an unapproved destination before DNS lookup');
  const target = await validateCustomToolEndpoint(url, async (hostname) => {
    assert.equal(hostname, approval.hostname);
    return [{ address: '172.22.3.203', family: 4 }];
  }, { privateNetworkAccess: true, resolvePrivateDestinationApproval: async () => approval });
  assert.equal(target.profile.privateNetworkAccess, true);
  assert.equal(resolvedAddressesAllowed([{ address: '172.22.3.203', family: 4 }], {
    ...target.profile, privateDestinationApproval: approval,
  }, target.profile.baseUrl), true);
  assert.equal(resolvedAddressesAllowed([
    { address: '172.22.3.203', family: 4 }, { address: '10.2.3.4', family: 4 },
  ], { ...target.profile, privateDestinationApproval: approval }, target.profile.baseUrl), false);
  assert.equal(resolvedAddressesAllowed([{ address: '127.0.0.1', family: 4 }], {
    ...target.profile, privateDestinationApproval: approval,
  }, target.profile.baseUrl), false);
  await assert.rejects(validateCustomToolEndpoint(url, async () => [
    { address: '172.22.3.203', family: 4 }, { address: '172.22.3.204', family: 4 },
  ], { privateNetworkAccess: true, resolvePrivateDestinationApproval: async () => approval }), /ADDRESS_NOT_ALLOWED/);
  await assert.rejects(validateCustomToolEndpoint(url, async () => [
    { address: '169.254.169.254', family: 4 },
  ], { privateNetworkAccess: true, resolvePrivateDestinationApproval: async () => approval }), /ADDRESS_NOT_ALLOWED/);
  await assert.rejects(validateCustomToolEndpoint('https://stagingatomic.ictasnukleer.com.tr:8443/', async () => [
    { address: '172.22.3.203', family: 4 },
  ], { privateNetworkAccess: true, resolvePrivateDestinationApproval: async () => approval }), /ADDRESS_NOT_ALLOWED/);
});

test('custom tool execution rechecks the live destination approval before resolving or connecting', async () => {
  let checks = 0;
  await assert.rejects(executeHttpTool({
    profile: {
      baseUrl: new URL('https://stagingatomic.ictasnukleer.com.tr/'),
      allowedHosts: ['stagingatomic.ictasnukleer.com.tr'],
      trustedInternal: false,
      privateNetworkAccess: true,
      resolvePrivateDestinationApproval: async () => { checks++; return undefined; },
    },
    path: '/', queryMappings: {},
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema, args: {}, timeoutMs: 1000, maxResponseBytes: 1000,
  }), /PRIVATE_DESTINATION_NOT_APPROVED/);
  assert.equal(checks, 1);
});

test('approval preview resolves only RFC1918 IPv4 answers and returns the exact origin', async () => {
  const result = await resolvePrivateDestination('https://stagingatomic.ictasnukleer.com.tr:443/', async () => [
    { address: '172.22.3.203', family: 4 }, { address: '10.1.2.3', family: 4 },
  ]);
  assert.deepEqual(result, {
    hostname: 'stagingatomic.ictasnukleer.com.tr', port: 443,
    addresses: ['10.1.2.3', '172.22.3.203'],
  });
  await assert.rejects(resolvePrivateDestination('https://unsafe.example/', async () => [
    { address: '8.8.8.8', family: 4 },
  ]), /ADDRESS_NOT_ALLOWED/);
  await assert.rejects(resolvePrivateDestination('https://unsafe.example/', async () => [
    { address: '172.22.3.203', family: 4 }, { address: '169.254.169.254', family: 4 },
  ]), /ADDRESS_NOT_ALLOWED/);
});

test('database-approved development loopback HTTP remains loopback-only and is disabled in production', async () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const options = { allowLocalHttp: true };
    const local = await validateCustomToolEndpoint('http://localhost:3000', async () => [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ], options);
    assert.equal(local.profile.loopbackOnly, true);
    assert.equal(local.endpoint, 'http://localhost:3000/');
    await assert.rejects(
      validateCustomToolEndpoint('http://localhost:3000', async () => [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.2', family: 4 },
      ], options),
      /ADDRESS_NOT_ALLOWED/,
    );
    assert.throws(() => customToolEndpoint('http://localhost:3000'), /INVALID_ENDPOINT/);
    assert.throws(() => customToolEndpoint('http://10.0.0.2:3000', options), /INVALID_ENDPOINT/);
    const executionTarget = customToolEndpoint('http://127.0.0.1:1', options);
    await assert.rejects(
      executeHttpTool({
        profile: executionTarget.profile,
        path: '/',
        queryMappings: {},
        inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
        outputSchema,
        args: {},
        timeoutMs: 1000,
        maxResponseBytes: 1000,
      }),
      (error: unknown) => error instanceof CustomToolError && error.category === 'NETWORK_ERROR',
    );

    process.env.NODE_ENV = 'production';
    assert.throws(() => customToolEndpoint('http://localhost:3000', options), /INVALID_ENDPOINT/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('generated parameter schema is strict and the default response schema accepts bounded JSON objects', () => {
  const input = jsonSchema({
    type: 'object',
    properties: { city: { type: 'string', description: 'City name' } },
    required: ['city'],
    additionalProperties: false,
  });
  assert.deepEqual(input.parse({ city: 'Istanbul' }), { city: 'Istanbul' });
  assert.throws(() => input.parse({ city: 'Istanbul', privateData: 'blocked' }));
  assert.deepEqual(
    jsonSchema({ type: 'object', properties: {}, required: [], additionalProperties: true }).parse({
      temperature: 22,
    }),
    { temperature: 22 },
  );
});

test('an omitted optional parameter is not added to the query and does not invalidate the call', async () => {
  await assert.rejects(
    executeHttpTool({
      profile: { baseUrl: new URL('http://localhost'), allowedHosts: ['localhost'], trustedInternal: false },
      path: '/weather',
      queryMappings: { units: 'units' },
      inputSchema: {
        type: 'object',
        properties: { units: { type: 'string' } },
        required: [],
        additionalProperties: false,
      },
      outputSchema,
      args: {},
      timeoutMs: 1000,
      maxResponseBytes: 1000,
    }),
    (error: unknown) => error instanceof CustomToolError && error.category === 'ADDRESS_NOT_ALLOWED',
  );
});

test('custom output schemas project disallowed API fields before returning data to the Agent', () => {
  const schema = {
    type: 'object',
    properties: {
      products: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            title: { type: 'string' },
            price: { type: 'number' },
            category: { type: 'string' },
          },
          required: ['id', 'title', 'price', 'category'],
          additionalProperties: false,
        },
      },
    },
    required: ['products'],
    additionalProperties: false,
  };
  const result = normalizeCustomToolOutput(
    {
      products: [{ id: 1, title: 'Laptop', price: 500, category: 'computers', description: 'large field' }],
      unrelated: 'large field',
    },
    schema,
  );
  assert.deepEqual(result, { products: [{ id: 1, title: 'Laptop', price: 500, category: 'computers' }] });
  assert.throws(
    () =>
      normalizeCustomToolOutput(
        { products: [{ id: 'invalid', title: 'Laptop', price: 500, category: 'computers' }] },
        schema,
      ),
    /OUTPUT_SCHEMA_MISMATCH/,
  );
});

test('custom output JSON Schemas accept security classifications without changing response validation', () => {
  const schema = {
    type: 'object',
    properties: {
      total: { type: 'number', 'x-sitepilot-security': 'aggregate' },
      employee: { type: 'string', 'x-sitepilot-security': 'personal' },
    },
    required: ['total', 'employee'],
    additionalProperties: false,
  };
  assert.deepEqual(normalizeCustomToolOutput({ total: 123456789, employee: 'Person A' }, schema), {
    total: 123456789,
    employee: 'Person A',
  });
  assert.throws(
    () => normalizeCustomToolOutput({ total: 'invalid', employee: 'Person A' }, schema),
    /OUTPUT_SCHEMA_MISMATCH/,
  );
});

test('custom tool outputs accept root arrays with the default and an explicit array schema', () => {
  const rows = [{ id: 1, name: 'Engineering' }, { id: 2, name: 'Finance' }];
  assert.deepEqual(
    normalizeCustomToolOutput(rows, {
      type: 'object', properties: {}, required: [], additionalProperties: true,
    }),
    rows,
  );
  assert.deepEqual(
    normalizeCustomToolOutput(rows, {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, name: { type: 'string' } },
        required: ['id', 'name'],
        additionalProperties: false,
      },
    }),
    rows,
  );
  assert.throws(() =>
    normalizeCustomToolOutput(
      [{ id: 'bad', name: 'Engineering' }],
      {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'integer' }, name: { type: 'string' } },
          required: ['id', 'name'],
          additionalProperties: false,
        },
      },
    ),
    /OUTPUT_SCHEMA_MISMATCH/,
  );
});

test('custom HTTP errors retain numeric status and response headers internally', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json', 'x-upstream': 'atomic' });
    response.end('{"error":"expired"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await assert.rejects(
      executeHttpTool({
        profile: { baseUrl: new URL(`http://127.0.0.1:${address.port}`), allowedHosts: ['127.0.0.1'], trustedInternal: true },
        path: '/',
        queryMappings: {},
        inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
        outputSchema,
        args: {},
        timeoutMs: 1000,
        maxResponseBytes: 1000,
      }),
      (error: unknown) =>
        error instanceof CustomToolError &&
        error.category === 'HTTP_STATUS' &&
        error.statusCode === 401 &&
        error.responseHeaders?.['x-upstream'] === 'atomic',
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
