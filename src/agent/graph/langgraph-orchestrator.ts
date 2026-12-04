import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../config.js';
import type { TypegraphService } from '../../typegraph/typegraph.service.js';
import type { StructuredDataService } from '../../documents/structured-data.service.js';
import type { BackendTools } from '../tools/backend-tools.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { RuntimeModelSnapshot } from '../../llm-admin/runtime-model.js';
import type { StructuredSelection } from '../conversation/structured-selection.js';
import { type AgentEvidencePackage, type EvidenceReferenceBinding } from './evidence.js';
import { createPrivacyGateway } from '../../privacy/privacy-gateway.js';
import type { PrivacyPolicyConfig } from '../../privacy/privacy-policies.js';
import {
  createAgentToolRegistry,
  plannedToolSelections,
  type ToolCatalogEntry,
  type CachedToolEvidence,
  type ToolEvidenceResult,
} from '../tools/tool-registry.js';
import { createSemanticRouter } from './semantic-router.js';
import { createPlannerNode, type AgentPlan, type PlannerState } from './planner-node.js';
import { createAnswerProvider } from './answer-provider.js';
import { createEvidencePreparationNodes } from './evidence-preparation-nodes.js';
import { createLangGraphModel } from './model-factory.js';
import { CLARIFICATION_SYSTEM_PROMPT } from './agent-prompts.js';
import { CustomToolError, classifyCustomToolFailure } from '../tools/custom-http-tool.js';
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
    privacySources?: Array<{ type: 'document' | 'registered-tool' | 'structured'; sourceId: string; documentVersionId?: string; version?: number; classification: string }>;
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
  const latest: CachedToolEvidence[] = [];
  for (const entry of results) {
    if (
      entry.kind !== 'tool' ||
      !Number.isInteger(entry.version) ||
      entry.result === undefined
    )
      continue;
    const input = entry.input;
    const inputSchema = entry.inputSchema;
    const outputSchema = entry.outputSchema;
    try {
      if (JSON.stringify({ input, inputSchema, data: entry.result, outputSchema }).length > 6000) continue;
    } catch {
      continue;
    }
    latest.push({
      toolId: entry.name,
      version: entry.version as number,
      input,
      ...(inputSchema ? { inputSchema } : {}),
      data: entry.result,
      ...(outputSchema ? { outputSchema } : {}),
      capturedAt: entry.capturedAt ?? new Date().toISOString(),
      ...(entry.classification ? { classification: entry.classification } : {}),
      ...(entry.invocationId ? { invocationId: entry.invocationId } : {}),
    });
  }
  return latest.slice(-4);
}

const GraphState = Annotation.Root({
  message: Annotation<string>,
  history: Annotation<GraphTurn[]>,
  memories: Annotation<Array<{ category: string; content: string }>>,
  previousSelection: Annotation<StructuredSelection | undefined>,
  previousContext: Annotation<
    | { summary?: string; entities?: string[]; sources?: Array<{ documentId?: string; filename: string; sourceRef: string }> }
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
  privacyPolicyConfig?: PrivacyPolicyConfig;
  resolveDocumentClassifications?: (ids: string[], tenantId: string) => Promise<Map<string, string>>;
  onPrivacyMetrics?: (metrics: ReturnType<ReturnType<typeof createPrivacyGateway>['snapshotMetrics']>) => Promise<void> | void;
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
  const privacy = createPrivacyGateway(deps.privacyPolicyConfig, deps.principal.tenantId);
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
    privacy.setDestination(state.runtime.planner);
    const fallback = `Please provide valid values for: ${fields.join(', ') || 'the required tool arguments'}.`;
    try {
      const model = (deps.models?.planner ?? createLangGraphModel(state.runtime.planner)).withStructuredOutput(
        clarificationSchema,
        { strict: false, includeRaw: true },
      );
      const startedAt = performance.now();
      const raw: any = await privacy.invoke(model,
        [
          new SystemMessage(CLARIFICATION_SYSTEM_PROMPT),
          new HumanMessage(
            JSON.stringify({
              request: state.message,
              conversation: privacy.protectConversationHistory(state.history.slice(-6), 'clarification', state.catalog)
                .map((turn) => ({ ...turn, content: turn.content.slice(-2000) })),
              fields,
            }),
          ),
        ],
        { signal: state.signal }, 'clarification', state.runtime.planner,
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
    privacy.setExecutionStage('tool_execution');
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
          kind: 'tool' as const,
          capturedAt: item.capturedAt,
          invocationId: item.invocationId,
          classification: item.classification,
          version: item.version,
          input: item.input,
          inputSchema: item.inputSchema,
          result: item.data,
          outputSchema: item.outputSchema,
        }))
      : [];
    let llmCalls = state.llmCalls;
    let recoveryUsed = false;
    let documentRecoveryUsed = false;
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
      console.info(JSON.stringify({
        event: 'agent_tool_execution_termination',
        requestId: state.requestId,
        route: state.route,
        selectedToolIds: [],
        terminationReason: plan.operation === 'clarify' ? 'planner_requested_clarification' : 'planner_selected_no_tool',
      }));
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
    const attemptedToolCalls = new Set<string>();
    const callKey = (selection: { id: string; args: unknown }) => {
      const args = selection.args && typeof selection.args === 'object' && !Array.isArray(selection.args)
        ? Object.fromEntries(Object.entries(selection.args as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
        : selection.args;
      return `${selection.id}:${JSON.stringify(args)}`;
    };
    for (let selectionIndex = 0; selectionIndex < selections.length; selectionIndex++) {
      const originalSelection = selections[selectionIndex]!;
      const selection = state.pendingToolCall?.toolId === originalSelection.id
        ? {
            ...originalSelection,
            args: { ...state.pendingToolCall.args, ...(originalSelection.args as Record<string, unknown> ?? {}) },
          }
        : originalSelection;
      const invocationKey = callKey(selection);
      if (attemptedToolCalls.has(invocationKey)) {
        console.info(JSON.stringify({
          event: 'agent_tool_execution_skipped',
          requestId: state.requestId,
          route: state.route,
          selectedToolId: selection.id,
          reason: 'identical_invocation_already_attempted',
        }));
        continue;
      }
      attemptedToolCalls.add(invocationKey);
      let result: Awaited<ReturnType<typeof toolRegistry.execute>>;
      executionAttempts++;
      try {
        result = await toolRegistry.execute(selection, {
          principal: state.principal,
          route: state.route,
          signal: state.signal,
          requestId: state.requestId,
          invocationId: randomUUID(),
          previousSelection: state.previousSelection,
          maxContextChars: state.runtime.answer.maxContextChars ?? config.answerMaxContextChars,
          catalog: state.catalog,
          backendTools: state.backendTools,
          progress: state.progress,
          restore: (value, schema) => privacy.restoreForTool(value, schema),
        });
      } catch (error) {
        const failure = classifyCustomToolFailure(error);
        if (!failure?.recoverable) throw error;
        sourceLimitations.push('An authorized tool could not retrieve data because the upstream service or network was unavailable.');
        if (!recoveryUsed && executionAttempts < 5) {
          recoveryUsed = true;
          const category = failure.category;
          // The backend already exhausts its bounded network/timeout/502-504 retry policy.
          const retrySafe = failure.retrySafe;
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
      const documentSearchData = result.result.kind === 'documents'
        ? result.result.result as { hits?: unknown[]; diagnostics?: { candidateDocumentCount?: number }; documentLocations?: Array<{ documentId: string }> }
        : undefined;
      const noDocumentHitLimitation = 'The specifically requested file returned no relevant authorized evidence; do not substitute another source.';
      if (documentSearchData?.hits?.length) {
        for (let index = sourceLimitations.length - 1; index >= 0; index--)
          if (sourceLimitations[index] === noDocumentHitLimitation) sourceLimitations.splice(index, 1);
      }
      sourceLimitations.push(...(result.result.sourceLimitations ?? []));
      answerStrategy = selections.length === 1 ? result.answerStrategy : undefined;
      const remainingAuthorizedStrategy = selections
        .slice(selectionIndex + 1)
        .some((item) => state.catalog.some((tool) => tool.id === item.id) && !attemptedToolCalls.has(callKey(item)));
      const hasAuthorizedDocumentCandidates = (documentSearchData?.diagnostics?.candidateDocumentCount ?? 0) > 0;
      const documentRecoveryEligible = selection.id === 'document_search' &&
        !documentSearchData?.hits?.length &&
        !documentRecoveryUsed &&
        executionAttempts < 5 &&
        !state.signal.aborted &&
        hasAuthorizedDocumentCandidates &&
        !remainingAuthorizedStrategy;
      if (selection.id === 'document_search' && !documentSearchData?.hits?.length && !documentRecoveryEligible) {
        console.info(JSON.stringify({
          event: 'document_retrieval_recovery_skipped',
          requestId: state.requestId,
          route: state.route,
          reason: !hasAuthorizedDocumentCandidates
            ? 'no_active_authorized_candidates'
            : remainingAuthorizedStrategy
              ? 'another_authorized_strategy_remains'
              : state.signal.aborted
                ? 'request_cancelled_or_deadline_reached'
                : executionAttempts >= 5
                  ? 'execution_budget_exhausted'
                  : 'recovery_already_attempted',
          executionAttempts,
          remainingAuthorizedStrategy,
        }));
      }
      if (
        selection.id === 'document_search' &&
        !documentSearchData?.hits?.length &&
        documentRecoveryEligible
      ) {
        documentRecoveryUsed = true;
        const args = selection.args as Record<string, unknown>;
        const hasResolvedDocument = (documentSearchData?.documentLocations?.length ?? 0) === 1;
        const availableStrategies = [
          'rephrase_hybrid_query',
          ...(hasResolvedDocument && args.mode !== 'document' ? ['bounded_document_retrieval'] : []),
        ];
        const recovery = await planner({
          ...state,
          llmCalls,
          recoveryContext: {
            category: 'DOCUMENT_SEARCH_RETURNED_NO_HITS',
            failedToolId: 'document_search',
            retrySafe: true,
            attemptedQuery: typeof args.query === 'string' ? args.query : state.message,
            ...(typeof args.source === 'string' ? { source: args.source } : {}),
            ...(typeof args.documentId === 'string' ? { documentId: args.documentId } : {}),
            ...(args.mode === 'document' || args.mode === 'relevant' ? { mode: args.mode } : {}),
            ...(Number.isInteger(args.offset) ? { offset: Number(args.offset) } : {}),
            attemptedCalls: [...attemptedToolCalls].slice(-5),
            availableStrategies,
            remainingExecutionAttempts: Math.max(0, 5 - executionAttempts),
          },
        } as PlannerState);
        llmCalls = recovery.llmCalls;
        const next = plannedToolSelections(recovery.plan, state.message).find((item) => {
          const nextArgs = item.args as Record<string, unknown>;
          return item.id === 'document_search' &&
            nextArgs.source === args.source &&
            nextArgs.documentId === args.documentId &&
            !attemptedToolCalls.has(callKey(item)) &&
            availableStrategies.length > 0 &&
            (nextArgs.query !== args.query || (nextArgs.mode === 'document' && args.mode !== 'document' && hasResolvedDocument)) &&
            ((nextArgs.mode ?? 'relevant') === (args.mode ?? 'relevant') || (nextArgs.mode === 'document' && hasResolvedDocument));
        });
        const accepted = recovery.plan.recoveryAction === 'retry' && Boolean(next);
        console.info(JSON.stringify({
          event: 'document_retrieval_recovery',
          requestId: state.requestId,
          route: state.route,
          category: 'DOCUMENT_SEARCH_RETURNED_NO_HITS',
          action: recovery.plan.recoveryAction ?? 'stop',
          selectedToolId: next?.id ?? null,
          accepted,
        }));
        if (accepted && next) {
          selections.push(next);
          answerStrategy = undefined;
        }
        plan = recovery.plan;
      }
    }
    console.info(JSON.stringify({
      event: 'agent_tool_execution_complete',
      requestId: state.requestId,
      route: state.route,
      selectedToolIds: selections.map((item) => item.id),
      executedToolIds: toolsCalled,
      terminationReason: toolResults.length ? 'tools_executed' : 'no_tool_evidence',
      documentHitCount: toolResults
        .filter((result) => result.kind === 'documents')
        .reduce((count, result) => count + (Array.isArray((result.result as any)?.hits) ? (result.result as any).hits.length : 0), 0),
    }));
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

  const { evidenceCollection: collectEvidence, sourceResolution, evidenceValidation } = createEvidencePreparationNodes({ resolveDocumentClassifications: deps.resolveDocumentClassifications });
  const evidenceCollection = async (state: typeof GraphState.State) => {
    privacy.setExecutionStage('evidence_collection');
    const result = await collectEvidence(state);
    const items = result.evidence.items;
    privacy.recordEvidenceCounts({
      total: items.length,
      documents: items.filter((item) => item.type === 'document').length,
      registeredTools: items.filter((item) => item.type === 'registered-tool').length,
      structured: items.filter((item) => item.type === 'structured').length,
    });
    return result;
  };
  const answerProvider = createAnswerProvider({ privacy, model: deps.models?.answer, onUsage: deps.onUsage });
  const finalization = async (state: typeof GraphState.State) => {
    privacy.setExecutionStage('finalization');
    await state.progress?.('stage', {
      stage: 'finalization',
      status: 'in_progress',
      message: 'Assembling final response',
    });
    const claims = state.claims.map((claim, claimIndex) => ({
      claimIndex,
      text: privacy.restoreForAnswer(claim.text),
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
        privacySources: evidenceIds.flatMap((id) => state.bindings.find((binding) => binding.evidenceId === id)?.privacySources ?? []),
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
        sources?: Array<{ documentId?: string; filename: string; sourceRef: string }>;
      };
      pendingToolCall?: PendingToolCall | null;
      toolEvidence?: CachedToolEvidence[];
    }): Promise<GraphResult> {
      const requestId = randomUUID();
      privacy.setRequestId(requestId);
      try {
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
          answer: privacy.restoreForAnswer(state.answer),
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
      } finally {
        await Promise.resolve(deps.onPrivacyMetrics?.(privacy.snapshotMetrics())).catch(() => undefined);
        privacy.reset();
      }
    },
  };
}
