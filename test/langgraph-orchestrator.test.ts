import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createLangGraphOrchestrator,
  SITEPILOT_GRAPH_EDGES,
  type AnswerModel,
  type PlannerModel,
  type RouterModel,
} from '../src/agent/graph/langgraph-orchestrator.js';
import { assertReadOnlyAtomicTool, type AtomicToolRegistration } from '../src/agent/graph/atomic-tool-contract.js';
import { CustomToolError } from '../src/agent/tools/custom-http-tool.js';

const principal = { userId: 'user-a', tenantId: 'tenant-a', authMethod: 'jwt' as const };
const runtime = {
  router: { provider: 'openai', model: 'router-test', apiKey: 'key', ollamaThink: false },
  planner: { provider: 'openai', model: 'planner-test', apiKey: 'key', ollamaThink: false },
  answer: { provider: 'google', model: 'answer-test', apiKey: 'key', ollamaThink: false },
};
function models(
  plan: unknown,
  response: { claims: Array<{ text: string; evidenceIds: string[] }>; missingInformation?: string[] },
  count = { router: 0, planner: 0, answer: 0 },
  inspectAnswer?: (messages: unknown[]) => void,
  route: 'conversation' | 'workspace' = 'conversation',
  inspectRouter?: (messages: unknown[]) => void,
  contextRelevant = false,
  inspectPlanner?: (messages: unknown[]) => void,
) {
  const router: RouterModel = {
    withStructuredOutput: () => ({
      invoke: async (messages) => {
        count.router++;
        inspectRouter?.(messages);
        return {
          parsed: { route, contextRelevant },
          raw: { usage_metadata: { input_tokens: 2, output_tokens: 1 } },
        };
      },
    }),
  };
  const planner: PlannerModel = {
    withStructuredOutput: () => ({
      invoke: async (messages) => {
        count.planner++;
        inspectPlanner?.(messages);
        return plan;
      },
    }),
  };
  const answer: AnswerModel = {
    withStructuredOutput: () => ({
      invoke: async (messages) => {
        count.answer++;
        inspectAnswer?.(messages);
        return {
          parsed: { ...response, missingInformation: response.missingInformation ?? [] },
          raw: { usage_metadata: { input_tokens: 4, output_tokens: 3 } },
        };
      },
    }),
  };
  return { router, planner, answer };
}

test('graph topology puts evidence preparation and validation before the only answer call', () => {
  assert.deepEqual(SITEPILOT_GRAPH_EDGES, [
    'START->router',
    'router->planner|tool_executor',
    'planner->tool_executor',
    'tool_executor->evidence_collection',
    'evidence_collection->source_resolution',
    'source_resolution->evidence_validation',
    'evidence_validation->answer_provider',
    'answer_provider->finalization',
    'finalization->END',
  ]);
});

test('ordinary conversation skips planner and tools, then uses the answer model once', async () => {
  const count = { router: 0, planner: 0, answer: 0 };
  const usageRoles: string[] = [];
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    principal,
    runtime,
    onUsage: (record) => {
      usageRoles.push(record.role);
    },
    models: models({}, { claims: [{ text: 'Hello!', evidenceIds: [] }] }, count),
  });
  const result = await graph.invoke({
    message: 'Hello there',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(result.answer, 'Hello!');
  assert.deepEqual(count, { router: 1, planner: 0, answer: 1 });
  assert.deepEqual(usageRoles, ['ROUTER', 'ANSWER']);
  assert.equal(result.llmCalls, 2);
  assert.deepEqual(result.sources, []);
});

test('structured Router decisions cover semantic, contextual, and multilingual requests', async () => {
  const cases: Array<{ message: string; route: 'conversation' | 'workspace' }> = [
    { message: 'What can you do?', route: 'conversation' },
    { message: 'Explain your abilities.', route: 'conversation' },
    { message: 'ما الخدمات التي تقدمها؟', route: 'conversation' },
    { message: 'Can you analyze Excel files?', route: 'conversation' },
    { message: 'Compare React and Angular.', route: 'conversation' },
    { message: 'Compare the two uploaded drawings.', route: 'workspace' },
    { message: 'Find me a better architecture.', route: 'conversation' },
    { message: 'Search my documents for safety violations.', route: 'workspace' },
    { message: 'لخص الملف الذي رفعته', route: 'workspace' },
  ];
  for (const sample of cases) {
    let routerPrompt = '';
    let answerPrompt = '';
    const count = { router: 0, planner: 0, answer: 0 };
    const selectedModels = models(
      { operation: 'retrieve', query: 'safety violations' },
      { claims: [{ text: 'Hello.', evidenceIds: [] }] },
      count,
      (messages) => {
        answerPrompt = JSON.stringify(messages);
      },
      sample.route,
      (messages) => {
        routerPrompt = JSON.stringify(messages);
      },
    );
    const graph = createLangGraphOrchestrator({
      typegraph: { searchDocuments: async () => ({ hits: [] }) } as any,
      structuredData: {} as any,
      backendTools: {
        catalog: async (who: any) => {
          assert.equal(who.tenantId, principal.tenantId);
          return [{ id: 'custom_read', description: 'Read authorized project data', input: {} }];
        },
      } as any,
      principal,
      runtime,
      models: selectedModels,
    });
    const result = await graph.invoke({
      message: sample.message,
      history: [{ role: 'assistant', content: 'Earlier workspace answer about the selected drawing.' }],
      previousSelection: {
        documentId: '00000000-0000-4000-8000-000000000001',
        versionId: '00000000-0000-4000-8000-000000000002',
        sheetName: 'Costs',
        columnName: 'Value',
        values: ['42'],
        filters: [],
      },
      previousContext: {
        summary: 'Prior tool result summary',
        entities: ['Drawing A'],
        sources: [{ filename: 'drawing-a.pdf', sourceRef: 'page 4' }],
      },
      signal: new AbortController().signal,
    });
    assert.ok(routerPrompt.includes(sample.message));
    assert.match(routerPrompt, /Earlier workspace answer/);
    assert.match(routerPrompt, /Costs/);
    assert.match(routerPrompt, /drawing-a\.pdf/);
    assert.match(routerPrompt, /custom_read/);
    assert.equal(count.router, 1);
    assert.equal(count.planner, sample.route === 'workspace' ? 1 : 0);
    assert.equal(count.answer, 1);
    if (sample.route === 'conversation') assert.match(answerPrompt, /Read authorized project data/);
    if (sample.route === 'workspace') assert.match(result.answer, /authorized workspace sources/i);
  }
});

test('invalid semantic Router output fails closed without planner or answer calls', async () => {
  let plannerCalls = 0;
  let answerCalls = 0;
  const router: RouterModel = {
    withStructuredOutput: () => ({ invoke: async () => ({ parsed: { route: 'maybe' } }) }),
  };
  const planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return {};
      },
    }),
  } as PlannerModel;
  const answer = {
    withStructuredOutput: () => ({
      invoke: async () => {
        answerCalls++;
        return {};
      },
    }),
  } as AnswerModel;
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    principal,
    runtime,
    models: { router, planner, answer },
  });
  await assert.rejects(
    graph.invoke({ message: 'What can you do?', history: [], signal: new AbortController().signal }),
    (error) => (error as Error).message === 'INVALID_MODEL_OUTPUT',
  );
  assert.equal(plannerCalls, 0);
  assert.equal(answerCalls, 0);
});

test('planner selects and executes multiple dynamically catalogued tools with scoped context', async () => {
  const executed: Array<{ id: string; args: unknown }> = [];
  let plannerPrompt = '';
  let answerPrompt = '';
  const backendTools = {
    catalog: async () => [
      {
        id: 'source_alpha',
        description: 'Read the first authorized source',
        input: {
          type: 'object',
          properties: { key: { type: 'string' } },
          required: ['key'],
          additionalProperties: false,
        },
        version: 1,
      },
      {
        id: 'source_beta',
        description: 'Read the second authorized source',
        input: {
          type: 'object',
          properties: { key: { type: 'string' } },
          required: ['key'],
          additionalProperties: false,
        },
        version: 1,
      },
    ],
    execute: async ({ id, args }: any) => {
      executed.push({ id, args });
      return { value: `${id}:${args.key}` };
    },
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async () => ({
        hits: [
          {
            sourceRef: 'unrelated.pdf (page 1)',
            content: 'Unrelated file result.',
            citation: { documentId: 'unrelated-id', filename: 'unrelated.pdf', chunkIndex: 0 },
          },
        ],
      }),
    } as any,
    backendTools: backendTools as any,
    principal,
    runtime,
    models: {
      router: {
        withStructuredOutput: () => ({
          invoke: async () => ({ parsed: { route: 'workspace', contextRelevant: true } }),
        }),
      },
      planner: {
        withStructuredOutput: () => ({
          invoke: async (messages) => {
            plannerPrompt = JSON.stringify(messages);
            return {
              operation: 'sequence',
              steps: [
                { operation: 'registered_tool', toolId: 'source_alpha', args: { key: 'shared-context' } },
                { operation: 'registered_tool', toolId: 'source_beta', args: { key: 'shared-context' } },
                { operation: 'retrieve', query: 'the requested facts', source: 'requested.pdf' },
              ],
            };
          },
        }),
      },
      answer: {
        withStructuredOutput: () => ({
          invoke: async (messages) => {
            answerPrompt = String((messages[1] as any).content);
            const evidenceIds = [...answerPrompt.matchAll(/"id":"([TE]\d+)"/g)].map(([, id]) => id!);
            return {
              parsed: {
                claims: [
                  {
                    text: 'Combined evidence from both sources.',
                    evidenceIds,
                  },
                ],
                missingInformation: [],
              },
            };
          },
        }),
      },
    },
  });

  const result = await graph.invoke({
    message: 'Combine the two relevant records',
    history: [{ role: 'assistant', content: 'We were discussing the same project.' }],
    previousContext: { summary: 'shared-context', entities: ['Project'], sources: [] },
    signal: new AbortController().signal,
  });

  assert.equal(result.answer, 'Combined evidence from both sources.');
  assert.equal(result.contextRelevant, true);
  assert.deepEqual(executed, [
    { id: 'source_alpha', args: { key: 'shared-context' } },
    { id: 'source_beta', args: { key: 'shared-context' } },
  ]);
  assert.deepEqual(result.toolsCalled, ['source_alpha', 'source_beta', 'documentSearch']);
  assert.match(plannerPrompt, /Read the first authorized source/);
  assert.match(plannerPrompt, /properties/);
  assert.match(plannerPrompt, /key/);
  assert.match(plannerPrompt, /shared-context/);
  assert.match(answerPrompt, /source_alpha:shared-context/);
  assert.match(answerPrompt, /source_beta:shared-context/);
  assert.match(answerPrompt, /requested file returned no relevant authorized evidence/);
});

test('router can drop stale structured context without changing authorization or history', async () => {
  let plannerPrompt = '';
  const graph = createLangGraphOrchestrator({
    typegraph: { searchDocuments: async () => ({ hits: [] }) } as any,
    principal,
    runtime,
    models: {
      router: {
        withStructuredOutput: () => ({
          invoke: async () => ({ parsed: { route: 'workspace', contextRelevant: false } }),
        }),
      },
      planner: {
        withStructuredOutput: () => ({
          invoke: async (messages) => {
            plannerPrompt = JSON.stringify(messages);
            return { operation: 'retrieve', query: 'new unrelated request' };
          },
        }),
      },
      answer: {
        withStructuredOutput: () => ({
          invoke: async () => ({ parsed: { claims: [], missingInformation: [] } }),
        }),
      },
    },
  });
  const result = await graph.invoke({
    message: 'Search the workspace for a new topic',
    history: [{ role: 'assistant', content: 'Older conversation remains available.' }],
    previousContext: { summary: 'stale-only-context-marker', entities: ['Old project'], sources: [] },
    signal: new AbortController().signal,
  });
  assert.equal(result.contextRelevant, false);
  assert.doesNotMatch(plannerPrompt, /stale-only-context-marker|Old project/);
  assert.match(plannerPrompt, /Older conversation remains available/);
});

test('requested document source is enforced against verified retrieval metadata', async () => {
  let searches = 0;
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async (query: string, limit: number) => {
        searches++;
        assert.equal(query, 'requested facts requested.pdf');
        assert.equal(limit, 64);
        return {
          hits: [
            {
              sourceRef: 'other.pdf (page 1)',
              content: 'Unrelated result.',
              citation: { documentId: 'other-id', filename: 'other.pdf', chunkIndex: 0 },
            },
            {
              sourceRef: 'requested.pdf (page 3)',
              content: 'Requested source evidence.',
              citation: {
                documentId: 'requested-id',
                filename: 'requested.pdf',
                chunkIndex: 2,
                pageNumber: 3,
              },
            },
          ],
        };
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'retrieve', query: 'requested facts', source: 'requested.pdf' },
      { claims: [{ text: 'Supported by the requested file.', evidenceIds: ['E1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Use requested.pdf only',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(searches, 1);
  assert.deepEqual(
    result.sources.map((source) => source.filename),
    ['requested.pdf'],
  );
});

test('missing requested document source is reported without substituting another file', async () => {
  let answerCalls = 0;
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async () => ({
        hits: [
          {
            sourceRef: 'other.pdf (page 1)',
            content: 'Unrelated result.',
            citation: { documentId: 'other-id', filename: 'other.pdf', chunkIndex: 0 },
          },
        ],
      }),
    } as any,
    principal,
    runtime,
    models: {
      ...models(
        { operation: 'retrieve', query: 'requested facts', source: 'requested.pdf' },
        { claims: [] },
        undefined,
        undefined,
        'workspace',
      ),
      answer: {
        withStructuredOutput: () => ({
          invoke: async () => {
            answerCalls++;
            return { parsed: { claims: [], missingInformation: [] } };
          },
        }),
      },
    },
  });
  const result = await graph.invoke({
    message: 'Use requested.pdf only',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(answerCalls, 1);
  assert.deepEqual(result.sources, []);
  assert.match(result.answer, /specifically requested file/);
  assert.match(result.answer, /did not substitute another source/);
});

test('workspace route resolves and validates authorized RAG evidence before structured answer generation', async () => {
  const order: string[] = [];
  const count = { router: 0, planner: 0, answer: 0 };
  const progress = async (_event: string, data: Record<string, unknown>) => {
    if (typeof data.stage === 'string') order.push(data.stage);
  };
  const typegraph = {
    searchDocuments: async (_q: string, _n: number, tenantId: string, userId: string) => {
      assert.equal(tenantId, principal.tenantId);
      assert.equal(userId, principal.userId);
      return {
        hits: [
          {
            sourceRef: 'report page 2',
            content: 'The beam is 350 mm wide.',
            citation: {
              documentId: 'doc-a',
              documentVersionId: 'v1',
              filename: 'report.pdf',
              chunkIndex: 1,
              pageNumber: 2,
            },
          },
        ],
      };
    },
  } as any;
  const selected = models(
    { operation: 'retrieve', query: 'beam width' },
    { claims: [{ text: 'The beam is 350 mm wide.', evidenceIds: ['E1'] }] },
    count,
    () => {
      assert.ok(order.indexOf('evidence_validation') < order.indexOf('answer_provider'));
      assert.equal(count.answer, 1);
    },
    'workspace',
  );
  const graph = createLangGraphOrchestrator({ typegraph, principal, runtime, models: selected, progress });
  const result = await graph.invoke({
    message: 'What does the report say about beam width?',
    history: [],
    signal: new AbortController().signal,
  });
  const firstStageIndexes = [
    'routing',
    'planning',
    'tool_execution',
    'evidence_collection',
    'source_resolution',
    'evidence_validation',
    'answer_provider',
    'finalization',
  ].map((stage) => order.indexOf(stage));
  assert.ok(firstStageIndexes.every((index) => index >= 0));
  assert.deepEqual(
    firstStageIndexes,
    [...firstStageIndexes].sort((a, b) => a - b),
  );
  assert.equal(result.answer, 'The beam is 350 mm wide.');
  assert.equal(result.verificationStatus, 'unverified');
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['E1']);
  assert.deepEqual(
    result.evidenceReferences[0]?.sources.map((source) => source.sourceRef),
    ['report page 2'],
  );
  assert.equal(result.sources[0]?.sourceRef, 'report page 2');
  assert.deepEqual(count, { router: 1, planner: 1, answer: 1 });
});

test('answer citations stay tied to selected retrieved chunks and retain exact PDF and Excel locations', async () => {
  let searches = 0;
  let answerPrompt = '';
  const pdf = {
    sourceRef: 'policy.pdf (page 2)',
    content: 'Policy evidence.',
    citation: {
      documentId: 'doc-pdf',
      documentVersionId: 'v-pdf',
      filename: 'policy.pdf',
      chunkIndex: 0,
      chunkId: 'pdf-chunk',
      pageNumber: 2,
      location: 'page 2',
    },
  };
  const excel = {
    sourceRef: 'costs.xlsx (sheet Costs, rows 4-5, cells A4:B5)',
    content: 'Sheet: Costs\nRows 4-5.',
    citation: {
      documentId: 'doc-xlsx',
      documentVersionId: 'v-xlsx',
      filename: 'costs.xlsx',
      chunkIndex: 1,
      chunkId: 'xlsx-chunk',
      sheetName: 'Costs',
      rowStart: 4,
      rowEnd: 5,
      cellRange: 'A4:B5',
    },
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async () => {
        searches++;
        return { hits: [pdf, { ...pdf }, excel] };
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'retrieve', query: 'policy and costs' },
      {
        claims: [
          { text: 'The policy states the condition.', evidenceIds: ['E1'] },
          { text: 'The spreadsheet covers costs.', evidenceIds: ['E2'] },
        ],
      },
      undefined,
      (messages) => {
        answerPrompt = JSON.stringify(messages);
      },
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Summarize policy and cost evidence.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(searches, 1);
  assert.deepEqual(
    result.evidenceReferences.map((reference) => reference.evidenceIds),
    [['E1'], ['E2']],
  );
  assert.deepEqual(
    result.evidenceReferences.map((reference) => reference.citationIds),
    [['C1'], ['C2']],
  );
  assert.deepEqual(
    result.sources.map((source) => source.citationId),
    ['C1', 'C2'],
  );
  assert.deepEqual(
    result.sources.map((source) => source.documentId),
    ['doc-pdf', 'doc-xlsx'],
  );
  assert.equal(result.sources[0]?.pageNumber, 2);
  assert.equal(result.sources[1]?.sheetName, 'Costs');
  assert.equal(result.sources[1]?.rowStart, 4);
  assert.equal(result.sources[1]?.rowEnd, 5);
  assert.equal(result.sources[1]?.cellRange, 'A4:B5');
  assert.match(answerPrompt, /request-scoped citations listed for each evidence item/i);
  assert.match(answerPrompt, /A4:B5/);
});

test('missing authorized evidence returns safely without calling Answer Provider', async () => {
  const count = { router: 0, planner: 0, answer: 0 };
  const graph = createLangGraphOrchestrator({
    typegraph: { searchDocuments: async () => ({ hits: [] }) } as any,
    principal,
    runtime,
    models: models({ operation: 'retrieve', query: 'policy' }, { claims: [] }, count, undefined, 'workspace'),
  });
  const result = await graph.invoke({
    message: 'Find policy details in the documents',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(result.citationValidation, 'no-evidence');
  assert.match(result.answer, /authorized workspace sources/i);
  assert.deepEqual(count, { router: 1, planner: 1, answer: 1 });
});

test('deterministic document inventory preserves its source evidence relationship', async () => {
  const graph = createLangGraphOrchestrator({
    typegraph: {
      listDocuments: async () => ({ documents: [{ id: 'd1', name: 'report.pdf', type: 'PDF' }] }),
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'registered_tool', toolId: 'list_documents', args: {} },
      { claims: [] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'List all documents in my workspace',
    history: [],
    signal: new AbortController().signal,
  });
  assert.match(result.answer, /report\.pdf/);
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['S1']);
  assert.deepEqual(result.evidenceReferences[0]?.sources, []);
  assert.equal(result.verificationStatus, 'unverified');
});

test('deterministic structured table keeps each row attached to its own source evidence id', async () => {
  const source = {
    documentId: 'doc-a',
    documentVersionId: 'v1',
    filename: 'rows.xlsx',
    sourceRef: 'rows.xlsx row 2',
    chunkIndex: 0,
  };
  const source2 = { ...source, sourceRef: 'rows.xlsx row 3', chunkIndex: 1 };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    structuredData: {
      lookupRows: async () => ({
        records: [
          { cells: [{ columnName: 'Name', value: 'Deniz' }], source },
          { cells: [{ columnName: 'Name', value: 'Aria' }], source: source2 },
        ],
        sources: [source, source2],
      }),
    } as any,
    principal,
    runtime,
    models: models(
      {
        operation: 'registered_tool',
        toolId: 'structured_row_lookup',
        args: { filters: [{ columnName: 'Name', operator: 'EQ', value: 'Deniz' }] },
      },
      { claims: [{ text: 'Deniz is in row 2.', evidenceIds: ['S1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Find Deniz in the spreadsheet',
    history: [],
    signal: new AbortController().signal,
  });
  assert.match(result.answer, /\| Name \|\n\| --- \|\n\| Deniz \|\n\| Aria \|/);
  assert.deepEqual(
    result.sources.map((item) => item.sourceRef),
    [source.sourceRef, source2.sourceRef],
  );
  assert.deepEqual(
    result.evidenceReferences.map((item) => item.evidenceIds),
    [['S1'], ['S2']],
  );
  assert.deepEqual(
    result.evidenceReferences.map((item) => item.sources[0]?.sourceRef),
    [source.sourceRef, source2.sourceRef],
  );
});

test('registered custom tools execute through the registry with current catalog version and provenance', async () => {
  const toolId = 'custom_read';
  let execution: unknown;
  const backendTools = {
    catalog: async () => [
      {
        id: toolId,
        description: 'Read authorized project data',
        input: {
          type: 'object',
          properties: { project: { type: 'string' } },
          required: ['project'],
          additionalProperties: false,
        },
        version: 3,
      },
    ],
    execute: async (...args: unknown[]) => {
      execution = args;
      return { total: 7 };
    },
  } as any;
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools,
    principal,
    runtime,
    models: models(
      { operation: 'registered_tool', toolId, args: { project: 'alpha' } },
      { claims: [{ text: 'There are 7 items.', evidenceIds: ['T1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Read project data',
    history: [],
    signal: new AbortController().signal,
  });
  assert.ok(execution);
  assert.equal((execution as unknown[])[0] && ((execution as unknown[])[0] as any).id, toolId);
  assert.equal(((execution as unknown[])[4] as any).snapshotVersion, 3);
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['T1']);
  assert.deepEqual(result.toolEvidence[0]?.input, { project: 'alpha' });
  assert.equal(result.toolEvidence[0]?.version, 3);
  assert.ok(result.toolEvidence[0]?.capturedAt);
});

test('related follow-up reuses compatible prior Custom Tool evidence when no new call is needed', async () => {
  const toolId = 'custom_department_hours';
  let executions = 0;
  let routerPrompt = '';
  let plannerPrompt = '';
  let answerPrompt = '';
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Read department overtime totals.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          output: {
            type: 'object',
            properties: {
              departments: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { totalHours: { type: 'number', 'x-sitepilot-security': 'aggregate' } },
                },
              },
            },
          },
          version: 2,
        },
      ],
      execute: async () => {
        executions++;
        return {};
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'respond' },
      { claims: [{ text: 'Department A has the highest total overtime.', evidenceIds: ['T1'] }] },
      undefined,
      (messages) => {
        answerPrompt = JSON.stringify(messages);
      },
      'workspace',
      (messages) => {
        routerPrompt = JSON.stringify(messages);
      },
      true,
      (messages) => {
        plannerPrompt = JSON.stringify(messages);
      },
    ),
  });
  const result = await graph.invoke({
    message: 'Which department has the most overtime?',
    history: [{ role: 'assistant', content: 'November 2026 results were retrieved.' }],
    toolEvidence: [
      {
        toolId,
        version: 2,
        input: { month: 11, year: 2026 },
        data: { period: '2026-11', departments: [{ name: 'Department A', totalHours: 184 }] },
        outputSchema: {
          type: 'object',
          properties: {
            departments: {
              type: 'array',
              items: {
                type: 'object',
                properties: { totalHours: { type: 'number', 'x-sitepilot-security': 'aggregate' } },
              },
            },
          },
        },
        capturedAt: new Date().toISOString(),
      },
    ],
    signal: new AbortController().signal,
  });
  assert.equal(executions, 0);
  assert.match(routerPrompt, /custom_department_hours/);
  assert.match(plannerPrompt, /custom_department_hours/);
  assert.match(answerPrompt, /FR_/);
  assert.equal(result.outcome, 'success');
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['T1']);
});

test('prior tool evidence is excluded after authorization loss or configuration version change', async () => {
  const toolId = 'custom_private_metrics';
  for (const catalog of [
    [],
    [
      {
        id: toolId,
        description: 'Read private metrics.',
        input: { type: 'object', properties: {}, required: [], additionalProperties: false },
        version: 2,
      },
    ],
  ]) {
    let plannerPrompt = '';
    const graph = createLangGraphOrchestrator({
      typegraph: {} as any,
      backendTools: { catalog: async () => catalog } as any,
      principal,
      runtime,
      models: models(
        {
          operation: 'respond',
          evidenceAssessment: {
            status: 'insufficient',
            evidenceIds: [],
            gaps: ['current authorized result'],
          },
        },
        { claims: [] },
        undefined,
        undefined,
        'workspace',
        undefined,
        true,
        (messages) => {
          plannerPrompt = JSON.stringify(messages);
        },
      ),
    });
    const result = await graph.invoke({
      message: 'Use the previous result.',
      history: [],
      toolEvidence: [
        {
          toolId,
          version: 1,
          input: {},
          data: { total: 987654321 },
          outputSchema: {
            type: 'object',
            properties: { total: { type: 'number', 'x-sitepilot-security': 'aggregate' } },
          },
          capturedAt: new Date().toISOString(),
        },
      ],
      signal: new AbortController().signal,
    });
    assert.equal(result.citationValidation, 'no-evidence');
    assert.doesNotMatch(plannerPrompt, /987654321/);
  }
});

test('an empty document search does not suppress a planned authorized Custom Tool call', async () => {
  const toolId = 'custom_totals';
  let executions = 0;
  const graph = createLangGraphOrchestrator({
    typegraph: { searchDocuments: async () => ({ hits: [] }) } as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Read department totals.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          version: 1,
        },
      ],
      execute: async () => {
        executions++;
        return { department: 'Department A', totalHours: 184 };
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'registered_tool', toolId, args: {} },
      { claims: [{ text: 'Department A has the most total overtime.', evidenceIds: ['T1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Which department has the most overtime?',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(executions, 1);
  assert.equal(result.outcome, 'success');
  assert.match(result.answer, /Department A/);
});

test('Planner selects a distinct authorized measure when prior similar evidence is insufficient', async () => {
  const priorTool = 'custom_limit_exceedances';
  const totalTool = 'custom_total_hours';
  let executionIds: string[] = [];
  let plannerPrompt = '';
  const modelSet = models(
    {
      operation: 'registered_tool',
      toolId: totalTool,
      args: { year: 2026, month: 11 },
      evidenceAssessment: {
        status: 'partial',
        evidenceIds: ['prior-tool'],
        gaps: ['total overtime hours by department'],
      },
    },
    { claims: [{ text: 'Department A has the highest total overtime.', evidenceIds: ['T2'] }] },
    undefined,
    (messages) => {
      assert.ok(JSON.stringify(messages).includes('totalHours'));
    },
    'workspace',
    undefined,
    true,
    (messages) => {
      plannerPrompt = JSON.stringify(messages);
    },
  );
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: priorTool,
          description: 'Count employees exceeding a configured threshold.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          output: {
            type: 'object',
            properties: { count: { type: 'integer', 'x-sitepilot-security': 'aggregate' } },
          },
          version: 1,
        },
        {
          id: totalTool,
          description: 'Calculate summed overtime hours for each department.',
          input: {
            type: 'object',
            properties: { year: { type: 'integer' }, month: { type: 'integer' } },
            required: ['year', 'month'],
            additionalProperties: false,
          },
          output: {
            type: 'object',
            properties: { totalHours: { type: 'number', 'x-sitepilot-security': 'aggregate' } },
          },
          version: 3,
        },
      ],
      execute: async ({ id }: any) => {
        executionIds.push(id);
        return { totalHours: 184, department: 'Department A' };
      },
    } as any,
    principal,
    runtime,
    models: modelSet,
  });
  const result = await graph.invoke({
    message: 'Which department had the greatest total overtime hours?',
    history: [{ role: 'assistant', content: 'The prior result counted employees over a limit.' }],
    toolEvidence: [
      {
        toolId: priorTool,
        version: 1,
        input: {},
        data: { count: 12 },
        outputSchema: {
          type: 'object',
          properties: { count: { type: 'integer', 'x-sitepilot-security': 'aggregate' } },
        },
        capturedAt: new Date().toISOString(),
      },
    ],
    signal: new AbortController().signal,
  });
  assert.deepEqual(executionIds, [totalTool]);
  assert.match(plannerPrompt, /employees exceeding a configured threshold/);
  assert.match(plannerPrompt, /summed overtime hours/);
  assert.equal(result.outcome, 'success');
});

test('empty evidence triggers one bounded Planner re-evaluation before a final explanation', async () => {
  const toolId = 'custom_lookup';
  let plannerCalls = 0;
  let executions = 0;
  const modelSet = models(
    { operation: 'respond' },
    { claims: [{ text: 'The authorized lookup returned a result.', evidenceIds: ['T1'] }] },
    undefined,
  );
  modelSet.planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return plannerCalls === 1
          ? { parsed: { operation: 'respond' } }
          : { parsed: { operation: 'registered_tool', toolId, args: {}, recoveryAction: 'alternative' } };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Look up authorized records.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          version: 1,
        },
      ],
      execute: async () => {
        executions++;
        return { found: true };
      },
    } as any,
    principal,
    runtime,
    models: {
      ...modelSet,
      router: {
        withStructuredOutput: () => ({
          invoke: async () => ({ parsed: { route: 'workspace', contextRelevant: false } }),
        }),
      },
    },
  });
  const result = await graph.invoke({
    message: 'Check this workspace data.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(plannerCalls, 2);
  assert.equal(executions, 1);
  assert.equal(result.outcome, 'success');
});

test('recoverable tool failure receives one Planner recovery decision and cannot loop', async () => {
  const first = 'custom_primary';
  const second = 'custom_fallback';
  let plannerCalls = 0;
  let executions = 0;
  const modelSet = models(
    { operation: 'registered_tool', toolId: first, args: {} },
    { claims: [{ text: 'The fallback returned Department A.', evidenceIds: ['T1'] }] },
    undefined,
    undefined,
    'workspace',
  );
  modelSet.planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return plannerCalls === 1
          ? { parsed: { operation: 'registered_tool', toolId: first, args: {} } }
          : {
              parsed: {
                operation: 'registered_tool',
                toolId: second,
                args: {},
                recoveryAction: 'alternative',
              },
            };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () =>
        [first, second].map((id) => ({
          id,
          description: 'Read authorized department data.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          version: 1,
        })),
      execute: async ({ id }: any) => {
        executions++;
        if (id === first || id === second) throw new CustomToolError('HTTP_STATUS', 503);
      },
    } as any,
    principal,
    runtime,
    models: modelSet,
  });
  const result = await graph.invoke({
    message: 'Read department data.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(plannerCalls, 2);
  assert.equal(executions, 2);
  assert.equal(result.outcome, 'empty');
  assert.match(result.answer, /required source was unavailable/i);
});

test('Planner may request one additional retry only for an explicitly safe upstream status', async () => {
  const toolId = 'custom_read_metric';
  let plannerCalls = 0;
  let executions = 0;
  const modelSet = models(
    { operation: 'registered_tool', toolId, args: { key: 'metric' } },
    { claims: [{ text: 'The metric is 42.', evidenceIds: ['T1'] }] },
    undefined,
    undefined,
    'workspace',
  );
  modelSet.planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return plannerCalls === 1
          ? { parsed: { operation: 'registered_tool', toolId, args: { key: 'metric' } } }
          : {
              parsed: {
                operation: 'registered_tool',
                toolId,
                args: { key: 'changed' },
                recoveryAction: 'retry',
              },
            };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Read a metric.',
          input: {
            type: 'object',
            properties: { key: { type: 'string' } },
            required: ['key'],
            additionalProperties: false,
          },
          version: 1,
        },
      ],
      execute: async ({ args }: any) => {
        executions++;
        assert.deepEqual(args, { key: 'metric' });
        if (executions === 1) throw new CustomToolError('HTTP_STATUS', 500);
        return { value: 42 };
      },
    } as any,
    principal,
    runtime,
    models: modelSet,
  });
  const result = await graph.invoke({
    message: 'Read the metric.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(plannerCalls, 2);
  assert.equal(executions, 2);
  assert.equal(result.outcome, 'success');
});

test('failed later tool recovers with an alternate capability and preserves earlier evidence', async () => {
  const summary = 'custom_summary';
  const unavailable = 'custom_primary_detail';
  const fallback = 'custom_secondary_detail';
  const executed: string[] = [];
  let plannerCalls = 0;
  let answerPrompt = '';
  const modelSet = models(
    {
      operation: 'sequence',
      steps: [
        { operation: 'registered_tool', toolId: summary, args: {} },
        { operation: 'registered_tool', toolId: unavailable, args: {} },
      ],
    },
    { claims: [{ text: 'The summary and fallback detail support this result.', evidenceIds: ['T1', 'T2'] }] },
    undefined,
    (messages) => {
      answerPrompt = JSON.stringify(messages);
    },
    'workspace',
  );
  modelSet.planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return plannerCalls === 1
          ? {
              parsed: {
                operation: 'sequence',
                steps: [
                  { operation: 'registered_tool', toolId: summary, args: {} },
                  { operation: 'registered_tool', toolId: unavailable, args: {} },
                ],
              },
            }
          : {
              parsed: {
                operation: 'registered_tool',
                toolId: fallback,
                args: {},
                recoveryAction: 'alternative',
              },
            };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () =>
        [summary, unavailable, fallback].map((id) => ({
          id,
          description: `Read ${id}.`,
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          version: 1,
        })),
      execute: async ({ id }: any) => {
        executed.push(id);
        if (id === unavailable) throw new CustomToolError('HTTP_STATUS', 503);
        return { summary: 'period totals', value: id === summary ? 3 : 8 };
      },
    } as any,
    principal,
    runtime,
    models: modelSet,
  });
  const result = await graph.invoke({
    message: 'Combine available details.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.deepEqual(executed, [summary, unavailable, fallback]);
  assert.equal(plannerCalls, 2);
  assert.match(answerPrompt, /FR_/);
  assert.match(answerPrompt, /period totals/);
  assert.equal(result.outcome, 'success');
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['T1', 'T2']);
});

test('custom tool missing required fields returns a clarification and durable pending call without executing', async () => {
  const toolId = 'custom_overtime';
  let executions = 0;
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const modelSet = models(
    { operation: 'registered_tool', toolId, args: {} },
    { claims: [] },
    undefined,
    undefined,
    'workspace',
  );
  let plannerCalls = 0;
  modelSet.planner = {
    withStructuredOutput: () => ({
      invoke: async () => {
        plannerCalls++;
        return plannerCalls === 1
          ? { parsed: { operation: 'registered_tool', toolId, args: {} } }
          : { parsed: { question: 'Hangi yıl ve ay için fazla mesai verilerini incelemek istiyorsunuz?' } };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Retrieve department overtime totals by year and month.',
          input: {
            type: 'object',
            properties: { year: { type: 'integer' }, month: { type: 'integer', minimum: 1, maximum: 12 } },
            required: ['year', 'month'],
            additionalProperties: false,
          },
          version: 1,
        },
      ],
      execute: async () => {
        executions++;
        return {};
      },
    } as any,
    principal,
    runtime,
    progress: async (name, data) => {
      events.push({ name, data });
    },
    models: modelSet,
  });
  const result = await graph.invoke({
    message: 'En fazla fazla mesai yapılan departman hangisi?',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(executions, 0);
  assert.equal(result.outcome, 'clarification');
  assert.deepEqual(result.pendingToolCall?.missingFields, ['year', 'month']);
  assert.equal(result.pendingToolCall?.toolId, toolId);
  assert.ok(events.some((event) => event.name === 'clarification_required'));
  assert.equal(result.answer, 'Hangi yıl ve ay için fazla mesai verilerini incelemek istiyorsunuz?');
  assert.equal(events.find((event) => event.name === 'clarification_required')?.data.question, result.answer);
});

test('a follow-up fills pending arguments, revalidates, and completes the same custom tool', async () => {
  const toolId = 'custom_overtime';
  let executionArgs: unknown;
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: toolId,
          description: 'Retrieve department overtime totals by year and month.',
          input: {
            type: 'object',
            properties: { year: { type: 'integer' }, month: { type: 'integer', minimum: 1, maximum: 12 } },
            required: ['year', 'month'],
            additionalProperties: false,
          },
          version: 1,
        },
      ],
      execute: async ({ args }: any) => {
        executionArgs = args;
        return { department: 'Engineering' };
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'registered_tool', toolId, args: { month: 11 } },
      { claims: [{ text: 'Engineering had the most overtime.', evidenceIds: ['T1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Kasım 2026',
    history: [{ role: 'assistant', content: 'Which year and month?' }],
    pendingToolCall: {
      toolId,
      args: { year: 2026 },
      missingFields: ['month'],
      intent: 'Find the department with most overtime.',
      attempts: 1,
    },
    signal: new AbortController().signal,
  });
  assert.deepEqual(executionArgs, { year: 2026, month: 11 });
  assert.equal(result.pendingToolCall, null);
  assert.deepEqual(result.toolsCalled, [toolId]);
  assert.equal(result.outcome, 'success');
});

test('a missing argument in a later tool keeps earlier successful tool evidence in graph state', async () => {
  const first = 'custom_summary';
  const second = 'custom_timeseries';
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [
        {
          id: first,
          description: 'Read the authorized summary.',
          input: { type: 'object', properties: {}, required: [], additionalProperties: false },
          version: 1,
        },
        {
          id: second,
          description: 'Read monthly metrics.',
          input: {
            type: 'object',
            properties: { month: { type: 'integer' } },
            required: ['month'],
            additionalProperties: false,
          },
          version: 1,
        },
      ],
      execute: async ({ id }: any) => ({ id, value: 1 }),
    } as any,
    principal,
    runtime,
    models: models(
      {
        operation: 'sequence',
        steps: [
          { operation: 'registered_tool', toolId: first, args: {} },
          { operation: 'registered_tool', toolId: second, args: {} },
        ],
      },
      { claims: [] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Compare the summary with monthly metrics.',
    history: [],
    signal: new AbortController().signal,
  });
  assert.deepEqual(result.toolsCalled, [first]);
  assert.equal(result.outcome, 'clarification');
  assert.equal(result.pendingToolCall?.toolId, second);
});

test('upstream failures get a safe answer while auth and permission failures are never treated as missing arguments', async () => {
  const toolId = 'custom_overtime';
  for (const category of [
    'HTTP_STATUS',
    'HTTP_STATUS_401',
    'NETWORK_ERROR',
    'TIMEOUT',
    'PER_USER_CREDENTIAL_REQUIRED',
    'TOOL_ACCESS_DENIED',
  ]) {
    const events: string[] = [];
    const graph = createLangGraphOrchestrator({
      typegraph: {} as any,
      backendTools: {
        catalog: async () => [
          {
            id: toolId,
            description: 'Retrieve overtime.',
            input: { type: 'object', properties: {}, required: [], additionalProperties: false },
            version: 1,
          },
        ],
        execute: async () => {
          throw new CustomToolError(
            category.startsWith('HTTP_STATUS') ? 'HTTP_STATUS' : category,
            category === 'HTTP_STATUS' ? 500 : category === 'HTTP_STATUS_401' ? 401 : undefined,
          );
        },
      } as any,
      principal,
      runtime,
      progress: async (name) => {
        events.push(name);
      },
      models: models(
        { operation: 'registered_tool', toolId, args: {} },
        { claims: [] },
        undefined,
        undefined,
        'workspace',
      ),
    });
    if (['HTTP_STATUS', 'NETWORK_ERROR', 'TIMEOUT'].includes(category)) {
      const result = await graph.invoke({
        message: 'Get overtime totals',
        history: [],
        signal: new AbortController().signal,
      });
      assert.equal(result.outcome, 'empty');
      assert.match(result.answer, /required source was unavailable/i);
    } else {
      await assert.rejects(
        graph.invoke({ message: 'Get overtime totals', history: [], signal: new AbortController().signal }),
        new RegExp(category === 'HTTP_STATUS_401' ? 'HTTP_STATUS' : category),
      );
    }
    assert.ok(!events.includes('clarification_required'), category);
  }
});

test('unregistered tools and invalid built-in arguments fail closed before execution', async () => {
  let customExecuted = false;
  let aggregateCalls = 0;
  const unauthorized = createLangGraphOrchestrator({
    typegraph: {} as any,
    backendTools: {
      catalog: async () => [],
      execute: async () => {
        customExecuted = true;
      },
    } as any,
    principal,
    runtime,
    models: models(
      { operation: 'registered_tool', toolId: 'custom_missing', args: {} },
      { claims: [] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  await assert.rejects(
    unauthorized.invoke({
      message: 'Read restricted data',
      history: [],
      signal: new AbortController().signal,
    }),
    /TOOL_UNAVAILABLE/,
  );
  assert.equal(customExecuted, false);

  const invalid = createLangGraphOrchestrator({
    typegraph: {} as any,
    structuredData: {
      aggregate: async () => {
        aggregateCalls++;
      },
    } as any,
    principal,
    runtime,
    models: models(
      {
        operation: 'registered_tool',
        toolId: 'structured_data_analytics',
        args: { operation: 'UNRECOGNIZED' },
      },
      { claims: [] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const invalidResult = await invalid.invoke({
    message: 'Analyze the spreadsheet',
    history: [],
    signal: new AbortController().signal,
  });
  assert.match(invalidResult.answer, /valid values|valid arguments/i);
  assert.equal(aggregateCalls, 0);
});

test('structured Excel analytics retain tenant scope and source-linked deterministic evidence', async () => {
  const source = {
    documentId: 'doc-a',
    documentVersionId: 'v1',
    filename: 'costs.xlsx',
    sourceRef: 'costs.xlsx (Sheet1, rows 2-4)',
    chunkIndex: 0,
  };
  let aggregateArgs: unknown[] = [];
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    structuredData: {
      aggregate: async (...args: unknown[]) => {
        aggregateArgs = args;
        return { operation: 'SUM', columnName: 'Cost', value: 42, sources: [source] };
      },
    } as any,
    principal,
    runtime,
    models: models(
      {
        operation: 'registered_tool',
        toolId: 'structured_data_analytics',
        args: { operation: 'SUM', columnName: 'Cost' },
      },
      { claims: [{ text: 'The total cost is 42.', evidenceIds: ['S1'] }] },
      undefined,
      undefined,
      'workspace',
    ),
  });
  const result = await graph.invoke({
    message: 'Sum the costs in my Excel file',
    history: [],
    signal: new AbortController().signal,
  });
  assert.equal(aggregateArgs[2], principal.tenantId);
  assert.match(result.answer, /42/);
  assert.deepEqual(result.evidenceReferences[0]?.evidenceIds, ['S1']);
  assert.equal(result.evidenceReferences[0]?.sources[0]?.sourceRef, source.sourceRef);
});

test('planner and answer receive masked request data while authorized source metadata stays complete', async () => {
  let answerPrompt = '';
  const planner: PlannerModel = {
    withStructuredOutput: () => ({
      invoke: async (messages) => {
        const prompt = JSON.stringify(messages);
        assert.doesNotMatch(prompt, /ali@example\.com/);
        const token = prompt.match(/\[FR_[^\]]+\]/)?.[0];
        assert.ok(token);
        return { operation: 'retrieve', query: `Find ${token} in the document` };
      },
    }),
  };
  const answer: AnswerModel = {
    withStructuredOutput: () => ({
      invoke: async (messages) => {
        answerPrompt = JSON.stringify(messages);
        assert.doesNotMatch(answerPrompt, /ali@example\.com/);
        const token = answerPrompt.match(/\[FR_[^\]]+\]/)?.[0];
        assert.ok(token);
        return {
          parsed: {
            claims: [{ text: `The contact is ${token}.`, evidenceIds: ['E1'] }],
            missingInformation: [],
          },
        };
      },
    }),
  };
  const typegraph = {
    searchDocuments: async () => {
      return {
        hits: [
          {
            sourceRef: 'contact ali@example.com page 1',
            content: 'Contact: ali@example.com',
            citation: { documentId: 'doc-a', filename: 'ali@example.com.pdf', chunkIndex: 0 },
          },
        ],
      };
    },
  } as any;
  const graph = createLangGraphOrchestrator({
    typegraph,
    principal,
    runtime,
    models: { ...models({}, { claims: [] }, undefined, undefined, 'workspace'), planner, answer },
  });
  const result = await graph.invoke({
    message: 'Find ali@example.com in the document',
    history: [],
    signal: new AbortController().signal,
  });
  assert.match(result.answer, /The contact is ali@example\.com\./);
  assert.match(JSON.stringify(result.sources), /ali@example\.com/);
  assert.doesNotMatch(answerPrompt, /ali@example\.com/);
});

test('malformed structured model output fails once without repair or another model call', async () => {
  let calls = 0;
  const answer: AnswerModel = {
    withStructuredOutput: () => ({
      invoke: async () => {
        calls++;
        return { parsed: null };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {} as any,
    principal,
    runtime,
    models: { ...models({}, { claims: [] }), answer },
  });
  await assert.rejects(
    graph.invoke({ message: 'Hi', history: [], signal: new AbortController().signal }),
    /ANSWER_GENERATION_INVALID/,
  );
  assert.equal(calls, 1);
});

test('workspace claims cannot omit their prepared evidence references', async () => {
  let answerCalls = 0;
  const answer: AnswerModel = {
    withStructuredOutput: () => ({
      invoke: async () => {
        answerCalls++;
        return {
          parsed: { claims: [{ text: 'Unsupported fact.', evidenceIds: [] }], missingInformation: [] },
        };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async () => ({
        hits: [
          {
            sourceRef: 'doc page 1',
            content: 'A supported fact.',
            citation: { documentId: 'd1', filename: 'doc.pdf', chunkIndex: 0 },
          },
        ],
      }),
    } as any,
    principal,
    runtime,
    models: {
      ...models({ operation: 'retrieve', query: 'fact' }, { claims: [] }, undefined, undefined, 'workspace'),
      answer,
    },
  });
  await assert.rejects(
    graph.invoke({
      message: 'Find the fact in the document',
      history: [],
      signal: new AbortController().signal,
    }),
    /ANSWER_GENERATION_INVALID/,
  );
  assert.equal(answerCalls, 1);
});

test('answer generation rejects a hallucinated citation ID without a recovery call', async () => {
  let answerCalls = 0;
  const answer: AnswerModel = {
    withStructuredOutput: () => ({
      invoke: async () => {
        answerCalls++;
        return {
          parsed: {
            claims: [{ text: 'Unsupported citation.', evidenceIds: ['E999'] }],
            missingInformation: [],
          },
        };
      },
    }),
  };
  const graph = createLangGraphOrchestrator({
    typegraph: {
      searchDocuments: async () => ({
        hits: [
          {
            sourceRef: 'doc.pdf (page 1)',
            content: 'A supported fact.',
            citation: { documentId: 'd1', filename: 'doc.pdf', chunkIndex: 0, pageNumber: 1 },
          },
        ],
      }),
    } as any,
    principal,
    runtime,
    models: {
      ...models({ operation: 'retrieve', query: 'fact' }, { claims: [] }, undefined, undefined, 'workspace'),
      answer,
    },
  });
  await assert.rejects(
    graph.invoke({ message: 'Find the fact', history: [], signal: new AbortController().signal }),
    /ANSWER_GENERATION_INVALID/,
  );
  assert.equal(answerCalls, 1);
});

test('Atomic registration contract remains read-only', () => {
  const registration: AtomicToolRegistration = {
    id: 'atomic_read',
    description: 'Read',
    readOnly: true,
    inputSchema: { parse: (value) => value },
    authorize: () => true,
    execute: async (value) => value,
  };
  assert.doesNotThrow(() => assertReadOnlyAtomicTool(registration));
  assert.throws(
    () => assertReadOnlyAtomicTool({ ...registration, readOnly: false } as any),
    /ATOMIC_TOOL_REGISTRATION_REJECTED/,
  );
});
