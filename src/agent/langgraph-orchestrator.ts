import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import type { TypegraphService } from '../typegraph/typegraph.service.js';
import type { StructuredDataService } from '../documents/structured-data.service.js';
import type { BackendTools } from './backend-tools.js';
import type { AuthPrincipal } from '../auth/auth.types.js';
import type { RuntimeModelSnapshot } from '../llm-admin/runtime-model.js';
import type { StructuredSelection } from './structured-selection.js';
import { type AgentEvidencePackage, type EvidenceReferenceBinding } from './evidence.js';
import { createExternalGptMasker } from './external-gpt-policy.js';
import {
  createAgentToolRegistry,
  plannedToolSelections,
  type ToolCatalogEntry,
  type CachedToolEvidence,
  type ToolEvidenceResult,
} from './tool-registry.js';
import { createSemanticRouter } from './semantic-router.js';
import { createPlannerNode, type AgentPlan, type PlannerState } from './planner-node.js';
import { createAnswerProvider } from './answer-provider.js';
import { createEvidencePreparationNodes } from './evidence-preparation-nodes.js';
import { createLangGraphModel } from './model-factory.js';
import { CustomToolError } from './custom-http-tool.js';
import type {
  GraphTurn,
  GraphProgress,
  GraphUsage,
  RouterModel,
  PlannerModel,
  AnswerModel,
  GraphSource,
} from './graph-model-types.js';
export type {
  GraphTurn,
  GraphProgress,
  GraphUsage,
  RouterModel,
  PlannerModel,
  AnswerModel,
  GraphSource,
} from './graph-model-types.js';

export type GraphResult = {
  answer: string;
  sources: GraphSource[];
  persistenceSources: GraphSource[];
  evidenceReferences: Array<{
    claimIndex: number;
    evidenceIds: string[];
    citationIds: string[];
    sources: GraphSource[];
  }>;
  toolsCalled: string[];
  citationValidation: 'valid' | 'no-evidence' | 'fallback';
  verificationStatus: 'unverified' | 'not_required';
  outcome: 'success' | 'empty' | 'clarification' | 'failure';
  executionStatus: 'completed' | 'failed';
  requestId: string;
  llmCalls: number;
  contextRelevant: boolean;
  pendingToolCall: PendingToolCall | null;
  toolEvidence: CachedToolEvidence[];
};
export const SITEPILOT_GRAPH_EDGES = [
  'START->router',
  'router->planner|tool_executor',
  'planner->tool_executor',
  'tool_executor->evidence_collection',
  'evidence_collection->source_resolution',
  'source_resolution->evidence_validation',
  'evidence_validation->answer_provider',
  'answer_provider->finalization',
  'finalization->END',
] as const;
type ToolResult = ToolEvidenceResult;
export type PendingToolCall = {
  toolId: string;
  args: Record<string, unknown>;
  missingFields: string[];
  intent: string;
  attempts: number;
};

function cacheableToolEvidence(results: ToolResult[]): CachedToolEvidence[] {
  const latest = new Map<string, CachedToolEvidence>();
  for (const entry of results) {
    const result = entry.result as {
      customToolId?: unknown;
      configurationVersion?: unknown;
      input?: unknown;
      inputSchema?: unknown;
      data?: unknown;
      outputSchema?: unknown;
      capturedAt?: unknown;
    };
    if (
      typeof result?.customToolId !== 'string' ||
      !Number.isInteger(result.configurationVersion) ||
      result.data === undefined
    )
      continue;
    const input = entry.input ?? result.input;
    const inputSchema = entry.inputSchema ?? result.inputSchema;
    const outputSchema = entry.outputSchema ?? result.outputSchema;
    try {
      if (JSON.stringify({ input, inputSchema, data: result.data, outputSchema }).length > 6000) continue;
    } catch {
      continue;
    }
    latest.set(result.customToolId, {
      toolId: result.customToolId,
      version: result.configurationVersion as number,
      input,
      ...(inputSchema ? { inputSchema } : {}),
      data: result.data,
      ...(outputSchema ? { outputSchema } : {}),
      capturedAt: entry.capturedAt ?? (typeof result.capturedAt === 'string' ? result.capturedAt : new Date().toISOString()),
    });
  }
  return [...latest.values()].slice(-4);
}

const GraphState = Annotation.Root({
  message: Annotation<string>,
  history: Annotation<GraphTurn[]>,
  memories: Annotation<Array<{ category: string; content: string }>>,
  previousSelection: Annotation<StructuredSelection | undefined>,
  previousContext: Annotation<
    | { summary?: string; entities?: string[]; sources?: Array<{ filename: string; sourceRef: string }> }
    | undefined
  >,
  principal: Annotation<AuthPrincipal>,
  signal: Annotation<AbortSignal>,
  requestId: Annotation<string>,
  runtime: Annotation<{
    router: RuntimeModelSnapshot;
    planner: RuntimeModelSnapshot;
    answer: RuntimeModelSnapshot;
  }>,
  backendTools: Annotation<BackendTools | undefined>,
  progress: Annotation<GraphProgress | undefined>,
  route: Annotation<'workspace' | 'conversation'>,
  contextRelevant: Annotation<boolean>,
  catalog: Annotation<ToolCatalogEntry[]>,
  plan: Annotation<AgentPlan | undefined>,
  pendingToolCall: Annotation<PendingToolCall | null>,
  recoveryContext: Annotation<PlannerState['recoveryContext']>,
  toolEvidence: Annotation<CachedToolEvidence[]>,
  toolResults: Annotation<ToolResult[]>,
  toolsCalled: Annotation<string[]>,
  sourceLimitations: Annotation<string[]>,
  answerStrategy: Annotation<string | undefined>,
  evidence: Annotation<AgentEvidencePackage | undefined>,
  bindings: Annotation<EvidenceReferenceBinding[]>,
  publicBindings: Annotation<EvidenceReferenceBinding[]>,
  persistenceSources: Annotation<GraphSource[]>,
  answer: Annotation<string>,
  claims: Annotation<Array<{ text: string; evidenceIds: string[] }>>,
  missingInformation: Annotation<string[]>,
  tableHeaders: Annotation<string[]>,
  sources: Annotation<GraphSource[]>,
  evidenceReferences: Annotation<
    Array<{ claimIndex: number; evidenceIds: string[]; citationIds: string[]; sources: GraphSource[] }>
  >,
  evidenceReadiness: Annotation<'authorized' | 'no-evidence' | 'invalid'>,
  citationValidation: Annotation<GraphResult['citationValidation']>,
  verificationStatus: Annotation<GraphResult['verificationStatus']>,
  outcome: Annotation<GraphResult['outcome']>,
  llmCalls: Annotation<number>,
});

/** Build a request-scoped graph. Existing TypeGraph and authorized BackendTools remain the only data access paths. */
export function createLangGraphOrchestrator(deps: {
  typegraph: TypegraphService;
  structuredData?: StructuredDataService;
  principal: AuthPrincipal;
  backendTools?: BackendTools;
  executionContext?: { conversationId: string; logicalRequestId: string };
  runtime: { router: RuntimeModelSnapshot; planner: RuntimeModelSnapshot; answer: RuntimeModelSnapshot };
  progress?: GraphProgress;
  onUsage?: (record: GraphUsage) => Promise<void> | void;
  onPlannerDiagnostic?: (diagnostic: {
    requestId: string;
    tenantId: string;
    availableToolIds: string[];
    selectedOperation: string;
    selectedToolId?: string;
    schemaValidationOutcome: string;
  }) => Promise<void> | void;
  models?: { router: RouterModel; planner: PlannerModel; answer: AnswerModel };
}) {
  const privacy = createExternalGptMasker(deps.principal.tenantId);
  const toolRegistry = createAgentToolRegistry(deps);
  const router = createSemanticRouter({
    catalog: toolRegistry.catalog,
    privacy,
    model: deps.models?.router,
    onUsage: deps.onUsage,
  });
  const planner = createPlannerNode({
    privacy,
    model: deps.models?.planner,
    onUsage: deps.onUsage,
    onDiagnostic: deps.onPlannerDiagnostic,
  });
  const clarificationSchema = z.object({ question: z.string().min(1).max(500) });
  const createClarificationQuestion = async (state: typeof GraphState.State, fields: string[]) => {
    const fallback = `Please provide valid values for: ${fields.join(', ') || 'the required tool arguments'}.`;
    try {
      const model = (deps.models?.planner ?? createLangGraphModel(state.runtime.planner)).withStructuredOutput(
        clarificationSchema,
        { strict: false, includeRaw: true },
      );
      const startedAt = performance.now();
      const raw: any = await model.invoke(
        [
          new SystemMessage(
            'Ask exactly one concise clarification question in the same language as the current user request. Request only the listed missing or invalid input fields. Do not guess values or explain backend behavior. Return only the structured question.',
          ),
          new HumanMessage(
            JSON.stringify({
              request: privacy.mask(state.message),
              conversation: state.history.slice(-6).map((turn) => ({
                role: turn.role,
                content: privacy.mask(turn.content.slice(-2000)),
              })),
              fields,
            }),
          ),
        ],
        { signal: state.signal },
      );
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'PLANNER',
        usage: raw?.raw?.usage_metadata,
        latencyMs: performance.now() - startedAt,
        status: 'success',
      });
      const parsed = clarificationSchema.safeParse(raw?.parsed ?? raw);
      return parsed.success ? parsed.data.question : fallback;
    } catch (error) {
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'PLANNER',
        latencyMs: 0,
        status: 'failed',
        error,
      });
      return fallback;
    }
  };
  const toolExecutor = async (state: typeof GraphState.State) => {
    await state.progress?.('stage', {
      stage: 'tool_execution',
      status: 'in_progress',
      message: 'Executing authorized tools',
    });
    let plan = state.plan ?? { operation: 'respond' as const };
    let selections = plannedToolSelections(plan, state.message);
    const reusableToolResults: ToolResult[] = state.contextRelevant
      ? state.toolEvidence.map((item) => ({
          name: item.toolId,
          capturedAt: item.capturedAt,
          result: {
            customToolId: item.toolId,
            configurationVersion: item.version,
            input: item.input,
            inputSchema: item.inputSchema,
            data: item.data,
            outputSchema: item.outputSchema,
            capturedAt: item.capturedAt,
          },
        }))
      : [];
    let llmCalls = state.llmCalls;
    let recoveryUsed = false;
    if (!selections.length && state.route === 'workspace' && plan.operation !== 'clarify' && !reusableToolResults.length) {
      const reevaluated = await planner({
        ...state,
        llmCalls,
        recoveryContext: { category: 'NO_VALIDATED_EVIDENCE', retrySafe: false },
      } as PlannerState);
      plan = reevaluated.plan;
      llmCalls = reevaluated.llmCalls;
      recoveryUsed = true;
      selections = plannedToolSelections(plan, state.message);
    }
    if (!selections.length) {
      const pendingToolCall = state.pendingToolCall
        ? state.pendingToolCall.attempts >= 2
          ? null
          : { ...state.pendingToolCall, attempts: state.pendingToolCall.attempts + 1 }
        : null;
      return {
        plan,
        toolResults: reusableToolResults,
        toolsCalled: [],
        pendingToolCall,
        toolEvidence: cacheableToolEvidence(reusableToolResults),
        llmCalls,
      };
    }
    const toolResults: ToolResult[] = [...reusableToolResults];
    const toolsCalled: string[] = [];
    const sourceLimitations: string[] = [];
    let answerStrategy: string | undefined;
    let executionAttempts = 0;
    for (const originalSelection of selections) {
      for (let index = toolResults.length - 1; index >= 0; index--)
        if ((toolResults[index]?.result as any)?.customToolId === originalSelection.id)
          toolResults.splice(index, 1);
      const selection = state.pendingToolCall?.toolId === originalSelection.id
        ? {
            ...originalSelection,
            args: { ...state.pendingToolCall.args, ...(originalSelection.args as Record<string, unknown> ?? {}) },
          }
        : originalSelection;
      let result: Awaited<ReturnType<typeof toolRegistry.execute>>;
      executionAttempts++;
      try {
        result = await toolRegistry.execute(selection, {
          principal: state.principal,
          signal: state.signal,
          requestId: state.requestId,
          previousSelection: state.previousSelection,
          maxContextChars: state.runtime.answer.maxContextChars ?? config.answerMaxContextChars,
          catalog: state.catalog,
          backendTools: state.backendTools,
          progress: state.progress,
          restore: (value) => {
            const restoreValue = (item: unknown): unknown =>
              typeof item === 'string'
                ? privacy.restore(item)
                : Array.isArray(item)
                  ? item.map(restoreValue)
                  : item && typeof item === 'object'
                    ? Object.fromEntries(Object.entries(item).map(([key, child]) => [key, restoreValue(child)]))
                    : item;
            return restoreValue(value);
          },
        });
      } catch (error) {
        const recoverableFailure = error instanceof CustomToolError && (
          ['NETWORK_ERROR', 'TIMEOUT'].includes(error.category) ||
          (error.category === 'HTTP_STATUS' &&
            (error.statusCode === 408 || error.statusCode === 429 || (error.statusCode ?? 0) >= 500))
        );
        if (!recoverableFailure) throw error;
        sourceLimitations.push('An authorized tool could not retrieve data because the upstream service or network was unavailable.');
        if (!recoveryUsed && executionAttempts < 5) {
          recoveryUsed = true;
          const category = (error as CustomToolError).category;
          // The backend already exhausts its bounded network/timeout/502-504 retry policy.
          const retrySafe = category === 'HTTP_STATUS' && [408, 500].includes((error as CustomToolError).statusCode ?? 0);
          const recovery = await planner({
            ...state,
            llmCalls,
            toolEvidence: [...(state.toolEvidence ?? []), ...cacheableToolEvidence(toolResults)],
            recoveryContext: { category, failedToolId: originalSelection.id, retrySafe },
          } as PlannerState);
          llmCalls = recovery.llmCalls;
          const nextSelections = plannedToolSelections(recovery.plan, state.message);
          if (recovery.plan.recoveryAction === 'retry' && retrySafe &&
            recovery.plan.operation === 'registered_tool' && recovery.plan.toolId === originalSelection.id) {
            selections.push({ id: originalSelection.id, args: originalSelection.args });
          } else if (recovery.plan.recoveryAction === 'alternative') {
            const alternative = nextSelections.find((item) => item.id !== originalSelection.id);
            if (alternative) selections.push(alternative);
          }
          plan = recovery.plan.operation === 'clarify' ? { operation: 'respond' } : recovery.plan;
        }
        continue;
      }
      if (result.status === 'unavailable') throw new CustomToolError('TOOL_UNAVAILABLE');
      if (result.status !== 'executed') {
        const missingFields = 'missingFields' in result && Array.isArray(result.missingFields)
          ? result.missingFields
          : [];
        const question = result.status === 'invalid'
          ? await createClarificationQuestion(state, missingFields)
          : 'I could not safely select an available capability. Please clarify your request.';
        const pendingToolCall: PendingToolCall | null = result.status === 'invalid'
          ? (state.pendingToolCall?.attempts ?? 0) >= 1
            ? null
            : {
              toolId: selection.id,
              args: (selection.args && typeof selection.args === 'object' ? selection.args : {}) as Record<string, unknown>,
              missingFields,
              intent: state.pendingToolCall?.intent ?? state.message,
              attempts: (state.pendingToolCall?.attempts ?? 0) + 1,
            }
          : null;
        return {
          plan: {
            operation: 'clarify',
            reply: question,
          },
          pendingToolCall,
          toolResults,
          toolsCalled,
          sourceLimitations,
          answerStrategy,
          llmCalls: state.llmCalls + (result.status === 'invalid' ? 1 : 0),
          toolEvidence: cacheableToolEvidence(toolResults),
        };
      }
      toolResults.push(result.result);
      toolsCalled.push(result.result.name);
      if (
        selection.id === 'document_search' &&
        typeof (selection.args as any)?.source === 'string' &&
        (result.result.result as any)?.hits?.length === 0
      )
        sourceLimitations.push(
          'The specifically requested file returned no relevant authorized evidence; do not substitute another source.',
        );
      answerStrategy = selections.length === 1 ? result.answerStrategy : undefined;
    }
    return {
      toolResults,
      toolsCalled,
      answerStrategy,
      sourceLimitations,
      pendingToolCall: null,
      toolEvidence: cacheableToolEvidence(toolResults),
      plan,
      llmCalls,
    };
  };

  const { evidenceCollection, sourceResolution, evidenceValidation } = createEvidencePreparationNodes({
    privacy,
  });
  const answerProvider = createAnswerProvider({ privacy, model: deps.models?.answer, onUsage: deps.onUsage });
  const finalization = async (state: typeof GraphState.State) => {
    await state.progress?.('stage', {
      stage: 'finalization',
      status: 'in_progress',
      message: 'Assembling final response',
    });
    const claims = state.claims.map((claim, claimIndex) => ({
      claimIndex,
      text: privacy.mask(claim.text),
      evidenceIds: claim.evidenceIds,
    }));
    const body = state.tableHeaders.length
      ? [
          `| ${state.tableHeaders.join(' | ')} |`,
          `| ${state.tableHeaders.map(() => '---').join(' | ')} |`,
          ...claims.map((claim) => claim.text),
        ].join('\n')
      : claims.map((claim) => claim.text).join('\n\n');
    const answer = [
      body,
    ]
      .filter(Boolean)
      .join('\n\n');
    await state.progress?.('stage', {
      stage: 'finalization',
      status: 'completed',
      message: 'Final response assembled',
    });
    const evidenceReferences = claims.map(({ claimIndex, evidenceIds }) => {
      const sources = evidenceIds.flatMap(
        (id) => state.publicBindings.find((binding) => binding.evidenceId === id)?.sources ?? [],
      );
      return {
        claimIndex,
        evidenceIds,
        citationIds: [...new Set(sources.map((source) => source.citationId))],
        sources,
      };
    });
    const sources = [
      ...new Map(
        evidenceReferences
          .flatMap((reference) => reference.sources)
          .map((source) => [
            `${source.documentId}:${source.documentVersionId ?? ''}:${source.chunkId ?? source.chunkIndex}:${source.sourceRef}`,
            source,
          ]),
      ).values(),
    ];
    return {
      answer,
      evidenceReferences,
      sources,
      persistenceSources: state.persistenceSources,
      verificationStatus:
        state.route === 'workspace'
          ? state.evidenceReadiness === 'authorized'
            ? ('unverified' as const)
            : ('not_required' as const)
          : ('not_required' as const),
      outcome: state.outcome,
      contextRelevant: state.contextRelevant,
        pendingToolCall: state.pendingToolCall,
    };
  };

  const graph = new StateGraph(GraphState)
    .addNode('router', router)
    .addNode('planner', planner)
    .addNode('tool_executor', toolExecutor)
    .addNode('evidence_collection', evidenceCollection)
    .addNode('source_resolution', sourceResolution)
    .addNode('evidence_validation', evidenceValidation)
    .addNode('answer_provider', (state) => answerProvider({ ...state, bindings: state.publicBindings }))
    .addNode('finalization', finalization)
    .addEdge(START, 'router')
    .addConditionalEdges('router', (state) => (state.route === 'workspace' ? 'planner' : 'tool_executor'), {
      planner: 'planner',
      tool_executor: 'tool_executor',
    })
    .addEdge('planner', 'tool_executor')
    .addEdge('tool_executor', 'evidence_collection')
    .addEdge('evidence_collection', 'source_resolution')
    .addEdge('source_resolution', 'evidence_validation')
    .addEdge('evidence_validation', 'answer_provider')
    .addEdge('answer_provider', 'finalization')
    .addEdge('finalization', END)
    .compile();

  return {
    graph,
    async invoke(input: {
      message: string;
      history: GraphTurn[];
      signal: AbortSignal;
      memories?: Array<{ category: string; content: string }>;
      previousSelection?: StructuredSelection;
      previousContext?: {
        summary?: string;
        entities?: string[];
        sources?: Array<{ filename: string; sourceRef: string }>;
      };
      pendingToolCall?: PendingToolCall | null;
      toolEvidence?: CachedToolEvidence[];
    }): Promise<GraphResult> {
      const requestId = randomUUID();
      const state = await graph.invoke({
        message: input.message,
        history: input.history,
        memories: input.memories ?? [],
        previousSelection: input.previousSelection,
        previousContext: input.previousContext,
        principal: deps.principal,
        signal: input.signal,
        requestId,
        runtime: deps.runtime,
        backendTools: deps.backendTools,
        progress: deps.progress,
        route: 'conversation',
        contextRelevant: false,
        catalog: [],
        plan: undefined,
        pendingToolCall: input.pendingToolCall ?? null,
        recoveryContext: undefined,
        toolEvidence: input.toolEvidence ?? [],
        toolResults: [],
        toolsCalled: [],
        sourceLimitations: [],
        answerStrategy: undefined,
        evidence: undefined,
        bindings: [],
        publicBindings: [],
        persistenceSources: [],
        answer: '',
        claims: [],
        missingInformation: [],
        tableHeaders: [],
        sources: [],
        evidenceReferences: [],
        evidenceReadiness: 'authorized',
        citationValidation: 'valid',
        verificationStatus: 'not_required',
        outcome: 'success',
        llmCalls: 0,
      });
      return {
        answer: state.answer,
        sources: state.sources,
        persistenceSources: state.persistenceSources,
        evidenceReferences: state.evidenceReferences,
        toolsCalled: state.toolsCalled,
        citationValidation: state.citationValidation,
        verificationStatus: state.verificationStatus,
        outcome: state.outcome,
        pendingToolCall: state.pendingToolCall,
        toolEvidence: state.toolEvidence,
        executionStatus: 'completed',
        requestId,
        llmCalls: state.llmCalls,
        contextRelevant: state.contextRelevant,
      };
    },
  };
}
