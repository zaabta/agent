import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPrivacyGateway } from '../src/privacy/privacy-gateway.js';

const external = { provider: 'openai' } as any;

test('aggregate values stay usable and schema-classified identifiers are reversible', () => {
  const privacy = createPrivacyGateway();
  privacy.setDestination(external);
  const output = privacy.protectEvidence(
    { total: 123456789, employeeId: 102938 },
    { type: 'object', properties: {
      total: { type: 'integer', 'x-sitepilot-security': 'aggregate' },
      employeeId: { type: 'integer', 'x-sitepilot-security': 'personal' },
    } },
  );
  assert.doesNotMatch(output, /123456789/);
  assert.doesNotMatch(output, /102938/);
  assert.match(output, /\[FR_/);
  assert.equal(privacy.restoreForAnswer(output), '{"total":"123456789","employeeId":"102938"}');
});

test('secret schema values are irreversibly redacted and unknown numbers restore only locally', () => {
  const privacy = createPrivacyGateway();
  privacy.setDestination(external);
  const output = privacy.protectEvidence(
    { apiCredential: 'synthetic-secret-923', recordNumber: 123456 },
    { type: 'object', properties: {
      apiCredential: { type: 'string', 'x-sitepilot-security': 'secret' },
      recordNumber: { type: 'integer' },
    } },
  );
  assert.doesNotMatch(output, /synthetic-secret-923|123456/);
  assert.match(output, /REDACTED_SECRET/);
  assert.match(output, /\[FR_/);
  assert.equal(privacy.restoreForAnswer(output), '{"apiCredential":"[REDACTED_SECRET]","recordNumber":"123456"}');
  assert.deepEqual(privacy.restoreForTool({ recordNumber: '123456' }), { recordNumber: 123456 });
});

test('x-sensitivity schema annotations are supported recursively', () => {
  const privacy = createPrivacyGateway();
  privacy.setDestination(external);
  const output = privacy.protectEvidence(
    { people: [{ employeeId: 'EMP-8042' }] },
    { type: 'object', properties: { people: { type: 'array', items: { type: 'object', properties: {
      employeeId: { type: 'string', 'x-sensitivity': 'personal' },
    } } } } },
  );
  assert.doesNotMatch(output, /EMP-8042/);
  assert.equal(privacy.restoreForAnswer(output), '{"people":[{"employeeId":"EMP-8042"}]}');
});

test('root classifications carry through nested arrays and objects', () => {
  const privacy = createPrivacyGateway();
  privacy.setDestination(external);
  const output = privacy.protectEvidence(
    { employees: [{ id: 'EMP-8042' }] },
    { type: 'object', 'x-sitepilot-security': 'personal' },
  );
  assert.doesNotMatch(output, /EMP-8042/);
  assert.equal(privacy.restoreForAnswer(output), '{"employees":[{"id":"EMP-8042"}]}');
});
