import assert from 'node:assert/strict';
import test from 'node:test';
import { maskMcpData } from '../../src/mcp-server/mcp-server.service.js';

test('masks configured fields recursively and personal data in text', () => {
  const output = maskMcpData({
    account: { email: 'person@example.com', accountNumber: '12345', password: 'never-log-this' },
    note: 'Call +1 555 123 4567',
  }, ['accountNumber'], true) as { account: { email: string; accountNumber: string; password: string }; note: string };
  assert.equal(output.account.email, '[EMAIL]');
  assert.equal(output.account.accountNumber, '[REDACTED]');
  assert.equal(output.account.password, '[REDACTED]');
  assert.match(output.note, /\[PHONE\]/);
});

test('leaves unconfigured fields intact when personal data masking is off', () => {
  assert.deepEqual(maskMcpData({ value: 'plain text' }, [], false), { value: 'plain text' });
});
