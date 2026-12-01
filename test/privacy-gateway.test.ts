import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HumanMessage } from '@langchain/core/messages';
import { createPrivacyGateway } from '../src/privacy/privacy-gateway.js';
import { createLangGraphModel } from '../src/agent/graph/model-factory.js';
import { config } from '../src/config.js';

const external = { provider: 'openai' } as any;

test('external requests are masked and answer references restore locally', async () => {
  const privacy = createPrivacyGateway();
  privacy.setDestination(external);
  const evidence = privacy.protectEvidence(
    { employee: 'Ahmet Yılmaz', employeeId: '102938' },
    {
      type: 'object',
      properties: {
        employee: { type: 'string', 'x-sitepilot-security': 'personal' },
        employeeId: { type: 'string', 'x-sitepilot-security': 'personal' },
      },
    },
  );
  let outbound = '';
  const response = await privacy.invoke(
    {
      invoke: async (messages: unknown) => {
        outbound = JSON.stringify(messages);
        const token = evidence.match(/\[FR_[^\]]+\]/)?.[0];
        return `Employee ${token}`;
      },
    },
    [new HumanMessage(`Question: who? Evidence: ${evidence}; email ali@example.test`)],
    undefined,
    'answer',
    external,
  );
  assert.doesNotMatch(outbound, /Ahmet Yılmaz|102938|ali@example\.test/);
  assert.match(outbound, /\[FR_/);
  assert.equal(privacy.restoreForAnswer(response), 'Employee Ahmet Yılmaz');
  const metrics = privacy.snapshotMetrics();
  assert.equal(metrics.providerTrust, 'EXTERNAL');
  assert.ok(metrics.maskedValueCount > 0);
  assert.ok(metrics.restoredValueCount > 0);
  assert.doesNotMatch(JSON.stringify(metrics), /Ahmet Yılmaz|102938|ali@example\.test/);
});

test('credential-like input is never restored into a model answer', async () => {
  const privacy = createPrivacyGateway();
  let outbound = '';
  const response = await privacy.invoke(
    {
      invoke: async (messages: unknown) => {
        outbound = JSON.stringify(messages);
        const token = outbound.match(/\[FR_[^\]]+\]/)?.[0];
        return `Credential ${token}`;
      },
    },
    [new HumanMessage('password=synthetic-only-secret')],
    undefined,
    'answer',
    external,
  );
  assert.doesNotMatch(outbound, /synthetic-only-secret/);
  assert.match(outbound, /FR_/);
  assert.match(privacy.restoreForAnswer(response), /Credential \[FR_[^\]]+\]/);
  assert.doesNotMatch(privacy.restoreForAnswer(response), /synthetic-only-secret/);
});

test('trusted local Ollama receives original content', async () => {
  const privacy = createPrivacyGateway();
  const local = { provider: 'ollama' } as any;
  let outbound = '';
  await privacy.invoke(
    {
      invoke: async (messages: unknown) => {
        outbound = JSON.stringify(messages);
        return 'ok';
      },
    },
    [new HumanMessage('Ahmet Yılmaz employee ID 102938')],
    undefined,
    'answer',
    local,
  );
  assert.match(outbound, /Ahmet Yılmaz/);
  assert.match(outbound, /102938/);
});

test('approved Ollama host is trusted and an unapproved remote Ollama host is masked', async () => {
  const savedUrl = config.ollamaUrl;
  try {
    config.ollamaUrl = 'http://ollama:11434';
    const privacy = createPrivacyGateway();
    let outbound = '';
    const local = { provider: 'ollama' } as any;
    await privacy.invoke(
      {
        invoke: async (input: unknown) => {
          outbound = JSON.stringify(input);
          return 'ok';
        },
      },
      [new HumanMessage('Ahmet Yılmaz email ali@example.test')],
      undefined,
      'answer',
      local,
    );
    assert.match(outbound, /Ahmet Yılmaz/);

    config.ollamaUrl = 'http://unapproved.internal:11434';
    outbound = '';
    await privacy.invoke(
      {
        invoke: async (input: unknown) => {
          outbound = JSON.stringify(input);
          return 'ok';
        },
      },
      [new HumanMessage('Ahmet Yılmaz email ali@example.test')],
      undefined,
      'answer',
      local,
    );
    assert.doesNotMatch(outbound, /Ahmet Yılmaz|ali@example\.test/);
    assert.match(outbound, /FR_/);
  } finally {
    config.ollamaUrl = savedUrl;
  }
});

test('the serialized OpenAI transport payload contains protected synthetic values only', async () => {
  const privacy = createPrivacyGateway();
  const external = {
    provider: 'openai',
    model: 'synthetic-test',
    apiKey: 'synthetic-api-key',
    ollamaThink: false,
  } as any;
  privacy.setDestination(external);
  const employeeEvidence = privacy.protectEvidence(
    { employeeId: '102938' },
    { type: 'object', properties: { employeeId: { type: 'string', 'x-sitepilot-security': 'personal' } } },
  );
  let outbound = '';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    outbound = String(init?.body ?? '');
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-synthetic',
        object: 'chat.completion',
        created: 1,
        model: 'synthetic-test',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  try {
    await privacy.invoke(
      createLangGraphModel(external),
      [new HumanMessage(`Employee Ahmet Yılmaz, ID ${employeeEvidence}, email ali@example.test`)],
      undefined,
      'answer',
      external,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.doesNotMatch(outbound, /Ahmet Yılmaz|102938|ali@example\.test/);
  assert.match(outbound, /FR_/);
});

test('external prompt policies block before invoking a provider', async () => {
  const privacy = createPrivacyGateway({
    rules: [
      {
        id: 'prompt-block',
        name: 'Block external prompts',
        enabled: true,
        action: 'BLOCK',
        source: 'prompt',
      },
    ],
    sensitiveTerms: [],
  });
  let invoked = false;
  await assert.rejects(
    privacy.invoke(
      {
        invoke: async () => {
          invoked = true;
          return 'unexpected';
        },
      },
      [new HumanMessage('synthetic safe prompt')],
      undefined,
      'answer',
      external,
    ),
    /PRIVACY_REQUEST_BLOCKED/,
  );
  assert.equal(invoked, false);
});
