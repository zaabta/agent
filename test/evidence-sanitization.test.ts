import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExternalGptMasker } from '../src/agent/external-gpt-policy.js';
import { maskEvidenceForModel } from '../src/agent/evidence-sanitization.js';

test('explicit aggregate classifications preserve large numeric measurements but redact unclassified numbers', () => {
  const output = maskEvidenceForModel(
    { total: 123456789, recordNumber: 123456789 },
    {
      type: 'object',
      properties: {
        total: { type: 'integer', 'x-sitepilot-security': 'aggregate' },
        recordNumber: { type: 'integer' },
      },
    },
    createExternalGptMasker('tenant-a'),
  );
  assert.equal(output, '{"total":123456789,"recordNumber":"[UNCLASSIFIED_NUMBER]"}');
});

test('an explicitly classified aggregate schema carries numeric preservation through nested result objects', () => {
  const output = maskEvidenceForModel(
    { total: 184, groups: [{ department: 'Operations', count: 7 }] },
    { type: 'object', 'x-sitepilot-security': 'aggregate' },
    createExternalGptMasker('tenant-a'),
  );
  assert.equal(output, '{"total":184,"groups":[{"department":"Operations","count":7}]}');
});

test('explicit personal and secret classifications redact values while ordinary secret patterns remain masked', () => {
  const output = maskEvidenceForModel(
    { contact: '+1 202 555 0198', apiCredential: 'sk-abcdefghijklmnop', aggregate: 24 },
    {
      type: 'object',
      properties: {
        contact: { type: 'string', 'x-sitepilot-security': 'personal' },
        apiCredential: { type: 'string', 'x-sitepilot-security': 'secret' },
        aggregate: { type: 'integer', 'x-sitepilot-security': 'aggregate' },
      },
    },
    createExternalGptMasker('tenant-a'),
  );
  assert.equal(output, '{"contact":"[REDACTED]","apiCredential":"[REDACTED]","aggregate":24}');
});
