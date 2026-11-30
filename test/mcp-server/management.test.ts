import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { McpServerService } from '../../src/mcp-server/mcp-server.service.js';

const principal = { tenantId: 'tenant-a', userId: 'user-a', authMethod: 'jwt' as const };
const serviceHarness = () => Object.create(McpServerService.prototype) as any;

test('client allowlists reject tools that are not exposed and allow removing stale grants', async () => {
  const service = serviceHarness();
  service.toolPolicies = async () => [
    { id: 'rag-search', enabled: true, readOnly: true },
    { id: 'disabled-tool', enabled: false, readOnly: true },
  ];

  await service.validateAllowedTools(principal, ['rag-search']);
  await assert.rejects(service.validateAllowedTools(principal, ['disabled-tool']), BadRequestException);
  await service.validateAllowedTools(principal, ['stale-tool'], ['stale-tool']);
});

test('client permission changes stay scoped to the active tenant client', async () => {
  const service = serviceHarness();
  let lookup: any;
  let update: any;
  service.prisma = {
    mcpOAuthClient: {
      findFirst: async (query: any) => { lookup = query; return { allowedTools: ['old-tool'] }; },
      updateMany: async (query: any) => { update = query; return { count: 1 }; },
    },
    auditLog: { create: async () => ({}) },
  };
  service.toolPolicies = async () => [{ id: 'new-tool', enabled: true, readOnly: true }];

  const result = await service.updateClientTools(principal, 'client-row', ['new-tool']);
  assert.deepEqual(lookup.where, { id: 'client-row', tenantId: 'tenant-a', revokedAt: null });
  assert.deepEqual(update.where, { id: 'client-row', tenantId: 'tenant-a', revokedAt: null });
  assert.deepEqual(update.data.allowedTools, ['new-tool']);
  assert.deepEqual(result, { id: 'client-row', allowedTools: ['new-tool'] });
});

test('filtered audit logs are paginated, tenant-scoped, and return sanitized fields', async () => {
  const service = serviceHarness();
  let query: any;
  const timestamp = new Date('2026-11-30T08:00:00.000Z');
  service.prisma = {
    auditLog: {
      count: async ({ where }: any) => { query = where; return 1; },
      findMany: async ({ where, skip, take }: any) => {
        query = where;
        assert.equal(skip, 25);
        assert.equal(take, 25);
        return [{ id: 'audit-row', tenantId: 'tenant-a', userId: 'user-a', action: 'mcp.server.tool_executed',
          details: { clientId: 'icn-client', toolName: 'document_search', durationMs: 45, status: 'SUCCESS', dataMasked: true, requestId: 'correlation-1', errorCategory: 'not-a-secret' },
          createdAt: timestamp, user: { username: 'alice' } }];
      },
    },
    mcpOAuthClient: { findMany: async () => [{ clientId: 'icn-client', name: 'Inspector' }] },
  };

  const page = await service.searchLogs('tenant-a', { page: 2, pageSize: 25, from: timestamp, clientId: 'icn-client', toolId: 'document_search', status: 'SUCCESS' });
  assert.equal(query.tenantId, 'tenant-a');
  assert.deepEqual(query.AND, [
    { details: { path: ['clientId'], equals: 'icn-client' } },
    { details: { path: ['toolName'], equals: 'document_search' } },
    { details: { path: ['status'], equals: 'SUCCESS' } },
  ]);
  assert.equal(page.total, 1);
  assert.equal(page.items[0].clientName, 'Inspector');
  assert.equal(page.items[0].userName, 'alice');
  assert.equal(page.items[0].dataMasked, true);
  assert.equal(page.items[0].correlationId, 'correlation-1');
});
