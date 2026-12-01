import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plannedToolSelections } from '../src/agent/tools/tool-registry.js';

test('planner execution deduplicates repeated native and namespaced tools', () => {
  const selected = plannedToolSelections({ operation: 'sequence', steps: [
    { operation: 'registered_tool', toolId: 'mcp_0123456789abcdef0123456789abcdef', args: { q: 'one' } },
    { operation: 'retrieve', query: 'report' },
    { operation: 'registered_tool', toolId: 'mcp_0123456789abcdef0123456789abcdef', args: { q: 'two' } },
    { operation: 'retrieve', query: 'other' },
  ] }, 'question');
  assert.deepEqual(selected.map((item) => item.id), ['mcp_0123456789abcdef0123456789abcdef', 'document_search']);
  assert.deepEqual(selected[0]?.args, { q: 'one' });
});
