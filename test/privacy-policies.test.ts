import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectivePrivacyAction, parsePrivacyPolicyConfig, resolvePrivacyDecision } from '../src/privacy/privacy-policies.js';
import { createPrivacyGateway } from '../src/privacy/privacy-gateway.js';
import { invalidatePrivacyPolicyCache, loadPrivacyPolicyConfig } from '../src/privacy/privacy-policies.js';
import { LlmAdminController } from '../src/llm-admin/llm-admin.controller.js';
import { INSTALLATION_OWNER_ONLY } from '../src/auth/installation-owner.decorator.js';
import { createEvidencePreparationNodes } from '../src/agent/graph/evidence-preparation-nodes.js';
import { createAgentToolRegistry } from '../src/agent/tools/tool-registry.js';
import { resolveProviderTrust } from '../src/privacy/privacy-policies.js';
import { config } from '../src/config.js';

test('local provider trust requires an independently approved normalized endpoint', () => {
  config.approvedLocalModelEndpoints = ['http://ollama:11434/'];
  assert.equal(resolveProviderTrust('ollama', 'http://127.0.0.1:11434/v1'), 'EXTERNAL');
  assert.equal(resolveProviderTrust('ollama', 'http://ollama:11434/v1'), 'LOCAL');
  assert.equal(resolveProviderTrust('ollama', 'http://unapproved:11434/v1'), 'EXTERNAL');
  assert.equal(resolveProviderTrust('ollama', 'https://example.com/v1'), 'EXTERNAL');
  config.approvedLocalModelEndpoints = ['https://example.com:11434'];
  assert.equal(resolveProviderTrust('ollama', 'https://example.com:11434/v1'), 'EXTERNAL');
  config.approvedLocalModelEndpoints = ['http://127.0.0.1:11434'];
  assert.equal(resolveProviderTrust('ollama', 'http://127.0.0.1:11434/v1'), 'LOCAL');
  assert.equal(resolveProviderTrust('openai', 'http://ollama:11434/v1'), 'EXTERNAL');
  config.approvedLocalModelEndpoints = [];
});

const external = { provider: 'openai' } as any;

test('privacy policy selectors match tenant, source, classification, and provider', () => {
  const policy = parsePrivacyPolicyConfig({
    rules: [
      {
        id: 'r1',
        name: 'approve aggregate totals',
        enabled: true,
        action: 'ALLOW',
        classification: 'AGGREGATE',
        source: 'structured',
        providerTrust: 'EXTERNAL',
        tenantId: 'tenant-a',
      },
    ],
  });
  assert.equal(
    effectivePrivacyAction(
      'AGGREGATE',
      { source: 'structured', providerTrust: 'EXTERNAL', tenantId: 'tenant-a' },
      policy.rules,
    ),
    'ALLOW',
  );
  assert.equal(effectivePrivacyAction('AGGREGATE', { providerTrust: 'EXTERNAL' }, []), 'MASK');
  assert.equal(
    effectivePrivacyAction(
      'INTERNAL',
      { source: 'document', providerTrust: 'EXTERNAL', tenantId: 'tenant-a' },
      policy.rules,
    ),
    'MASK',
  );
  assert.equal(
    effectivePrivacyAction(
      'INTERNAL',
      { source: 'structured', providerTrust: 'EXTERNAL', tenantId: 'tenant-b' },
      policy.rules,
    ),
    'MASK',
  );
});

test('mandatory baseline prevents external rules from allowing secrets, restricted, and unknown values', () => {
  const rules = parsePrivacyPolicyConfig({
    rules: ['SECRET', 'RESTRICTED', 'UNKNOWN'].map((classification, index) => ({
      id: String(index),
      name: 'attempted allow',
      enabled: true,
      action: 'ALLOW',
      classification,
    })),
  }).rules;
  assert.equal(effectivePrivacyAction('SECRET', { providerTrust: 'EXTERNAL' }, rules), 'REDACT');
  assert.equal(effectivePrivacyAction('RESTRICTED', { providerTrust: 'EXTERNAL' }, rules), 'BLOCK');
  assert.equal(effectivePrivacyAction('UNKNOWN', { providerTrust: 'EXTERNAL' }, rules), 'MASK');
  assert.equal(
    effectivePrivacyAction(
      'UNKNOWN',
      { providerTrust: 'EXTERNAL', source: 'document', documentClassification: 'UNKNOWN' },
      rules,
    ),
    'BLOCK',
  );
});

test('UNKNOWN document approval is bound to one source, external provider, and disclosure purpose', () => {
  const rules = parsePrivacyPolicyConfig({ rules: [{
    id: 'unknown-source-approval', name: 'Synthetic scoped approval', enabled: true, action: 'ALLOW',
    classification: 'UNKNOWN', documentClassification: 'UNKNOWN', source: 'document',
    sourceId: '11111111-1111-4111-8111-111111111111', provider: 'openai', purpose: 'answer', providerTrust: 'EXTERNAL',
  }] }).rules;
  const matching = {
    source: 'document', sourceId: '11111111-1111-4111-8111-111111111111', provider: 'openai', purpose: 'answer',
    documentClassification: 'UNKNOWN' as const, providerTrust: 'EXTERNAL' as const,
  };
  assert.equal(resolvePrivacyDecision('UNKNOWN', matching, rules).action, 'MASK');
  assert.equal(resolvePrivacyDecision('UNKNOWN', { ...matching, sourceId: '22222222-2222-4222-8222-222222222222' }, rules).action, 'BLOCK');
  assert.equal(resolvePrivacyDecision('UNKNOWN', { ...matching, provider: 'google' }, rules).action, 'BLOCK');
  assert.equal(resolvePrivacyDecision('UNKNOWN', { ...matching, purpose: 'planner' }, rules).action, 'BLOCK');
});

test('runtime policy changes are picked up after cache invalidation without a restart', async () => {
  let value = JSON.stringify({ rules: [], sensitiveTerms: ['synthetic-one'] });
  const prisma = {
    runtimeSetting: {
      findUnique: async ({ where }: any) => (where.key === 'PRIVACY_POLICIES' ? { value } : null),
    },
  } as any;
  invalidatePrivacyPolicyCache();
  assert.deepEqual((await loadPrivacyPolicyConfig(prisma)).sensitiveTerms, ['synthetic-one']);
  value = JSON.stringify({ rules: [], sensitiveTerms: ['synthetic-two'] });
  invalidatePrivacyPolicyCache();
  assert.deepEqual((await loadPrivacyPolicyConfig(prisma)).sensitiveTerms, ['synthetic-two']);
});

test('privacy administration and document classification routes require installation-owner authorization', () => {
  for (const name of [
    'privacy',
    'createPrivacyPolicy',
    'updatePrivacyPolicy',
    'disablePrivacyPolicy',
    'updatePrivacyTerms',
  ])
    assert.equal(
      Reflect.getMetadata(INSTALLATION_OWNER_ONLY, (LlmAdminController.prototype as any)[name]),
      true,
      name,
    );
});

test('unauthorized tool selections are rejected before protected arguments are restored', async () => {
  let restoreCalls = 0;
  const backendTools = {
    catalog: async () => [
      {
        id: 'custom_synthetic',
        description: 'Synthetic',
        input: { type: 'object', properties: {}, additionalProperties: true },
        version: 1,
      },
    ],
  };
  const registry = createAgentToolRegistry({ typegraph: {} as any, backendTools: backendTools as any });
  const catalog = await registry.catalog({
    userId: 'user-synthetic',
    tenantId: '',
    authMethod: 'jwt',
  } as any);
  await assert.rejects(
    registry.execute(
      { id: 'custom_synthetic', args: {} },
      {
        principal: { userId: 'user-synthetic', tenantId: '', authMethod: 'jwt' } as any,
        signal: AbortSignal.timeout(1000),
        requestId: 'request-synthetic',
        maxContextChars: 1000,
        catalog,
        backendTools: backendTools as any,
        restore: (value) => {
          restoreCalls++;
          return value;
        },
      },
    ),
    /REGISTERED_TOOL_UNAUTHORIZED/,
  );
  assert.equal(restoreCalls, 0);
});

test('retrieved document classification propagates to every chunk evidence item', async () => {
  const nodes = createEvidencePreparationNodes({
    resolveDocumentClassifications: async (ids, tenantId) => {
      assert.deepEqual(ids, ['doc-synthetic']);
      assert.equal(tenantId, 'tenant-synthetic');
      return new Map([['doc-synthetic', 'CONFIDENTIAL']]);
    },
  });
  const state: any = {
    requestId: 'request-synthetic',
    principal: { tenantId: 'tenant-synthetic', userId: 'user-synthetic' },
    history: [],
    route: 'workspace',
    bindings: [],
    toolResults: [
      {
        name: 'documentSearch',
        result: {
          hits: [
            {
              sourceRef: 'synthetic.pdf (page 1)',
              content: 'Synthetic content',
              citation: { documentId: 'doc-synthetic', filename: 'synthetic.pdf', chunkIndex: 0 },
            },
            {
              sourceRef: 'synthetic.pdf (page 2)',
              content: 'Synthetic content two',
              citation: { documentId: 'doc-synthetic', filename: 'synthetic.pdf', chunkIndex: 1 },
            },
          ],
        },
      },
    ],
  };
  Object.assign(state, await nodes.evidenceCollection(state));
  await nodes.sourceResolution(state);
  assert.deepEqual(
    state.evidence.items.map((item: any) => item.privacyClassification),
    ['CONFIDENTIAL', 'CONFIDENTIAL'],
  );
});

test('configured terms mask external text and document classification blocks confidential evidence', () => {
  const privacy = createPrivacyGateway({
    rules: [
      { id: 'term', name: 'Internal project term', enabled: true, action: 'MASK', terms: ['project-orchid'] },
    ],
    sensitiveTerms: [],
  });
  privacy.setDestination(external);
  assert.doesNotMatch(
    privacy.mask('project-orchid', { source: 'document', documentClassification: 'INTERNAL' }),
    /project-orchid/,
  );
  assert.throws(
    () =>
      privacy.mask('ordinary synthetic text', { source: 'document', documentClassification: 'CONFIDENTIAL' }),
    /PRIVACY_REQUEST_BLOCKED/,
  );
  assert.throws(
    () =>
      privacy.mask('synthetic unclassified document content', {
        source: 'document',
        documentClassification: 'UNKNOWN',
      }),
    /PRIVACY_REQUEST_BLOCKED/,
  );
});

test('invalid policy configuration is rejected before persistence', () => {
  assert.throws(() =>
    parsePrivacyPolicyConfig({
      rules: [{ id: 'x', name: 'bad', enabled: true, action: 'ALLOW', surprise: true }],
    }),
  );
});

test('legacy context classifications parse as internal', () => {
  const policy = parsePrivacyPolicyConfig({
    rules: [
      { id: 'legacy', name: 'legacy context', enabled: true, action: 'MASK', classification: 'context' },
    ],
  });
  assert.equal(policy.rules[0]?.classification, 'INTERNAL');
});

test('document phrases preserve surrounding context and whole-chunk terms fail closed', () => {
  const privacy = createPrivacyGateway({
    rules: [],
    sensitiveTerms: ['project-orchid', 'Whole synthetic document chunk'],
  });
  privacy.setDestination(external);
  const masked = privacy.mask('The project-orchid reference appears in this synthetic sentence.', {
    source: 'document',
    documentClassification: 'INTERNAL',
    unstructured: true,
  });
  assert.match(masked, /^The .* reference appears in this synthetic sentence\.$/);
  assert.doesNotMatch(masked, /project-orchid/);
  assert.throws(
    () =>
      privacy.mask('Whole synthetic document chunk', {
        source: 'document',
        documentClassification: 'INTERNAL',
        unstructured: true,
      }),
    /PRIVACY_REQUEST_BLOCKED/,
  );
});
