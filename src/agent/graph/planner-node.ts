import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { RuntimeModelSnapshot } from '../../llm-admin/runtime-model.js';
import type { StructuredSelection } from '../conversation/structured-selection.js';
import { createLangGraphModel } from './model-factory.js';
import { buildPlannerPrompt, PLANNER_SYSTEM_PROMPT } from './agent-prompts.js';
import { boundedConversationContext } from './retrieval-policy.js';
import { normalizeUsage } from './graph-usage.js';
import { structuredOutputMethod } from '../../llm-admin/model-capabilities.js';
import type { GraphProgress, GraphUsage, PlannerModel } from './graph-model-types.js';
import type { CachedToolEvidence, ToolCatalogEntry } from '../tools/tool-registry.js';
import { AgentRequestFailure } from './provider-errors.js';
import { CustomToolError } from '../tools/custom-http-tool.js';
import type { PrivacyGateway } from '../../privacy/privacy-gateway.js';

const planStepSchema = z.object({
  operation: z.enum(['retrieve', 'registered_tool']),
  query: z.string().max(600).optional(),
  source: z.string().min(1).max(500).optional(),
  toolId: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .optional(),
  args: z.record(z.string(), z.unknown()).optional(),
});

const evidenceAssessmentSchema = z.object({
  status: z.enum(['sufficient', 'partial', 'insufficient']),
  evidenceIds: z.array(z.string().max(40)).max(24),
  gaps: z.array(z.string().max(300)).max(8),
});

export const planSchema = z.object({
  operation: z.enum(['respond', 'retrieve', 'registered_tool', 'sequence', 'clarify']),
  query: z.string().max(600).optional(),
  source: z.string().min(1).max(500).optional(),
  toolId: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(planStepSchema).min(2).max(4).optional(),
  reply: z.string().max(500).optional(),
  evidenceAssessment: evidenceAssessmentSchema.optional(),
  recoveryAction: z.enum(['retry', 'alternative', 'partial', 'stop']).optional(),
});
export type AgentPlan = z.infer<typeof planSchema>;

export type PlannerState = {
  message: string;
  history: import('./graph-model-types.js').GraphTurn[];
  memories: Array<{ category: string; content: string }>;
  previousSelection?: StructuredSelection;
  previousContext?: {
    summary?: string;
    entities?: string[];
    sources?: Array<{ documentId?: string; documentVersionId?: string; privacyClassification?: string; filename: string; sourceRef: string }>;
  };
  principal: AuthPrincipal;
  signal: AbortSignal;
  requestId: string;
  runtime: { planner: RuntimeModelSnapshot };
  catalog: ToolCatalogEntry[];
  toolEvidence?: CachedToolEvidence[];
  pendingToolCall?: {
    toolId: string;
    args: Record<string, unknown>;
    missingFields: string[];
    intent: string;
    attempts: number;
  } | null;
  recoveryContext?: {
    category: string;
    failedToolId?: string;
    retrySafe: boolean;
    attemptedQuery?: string;
    source?: string;
    documentId?: string;
    mode?: 'relevant' | 'document';
    offset?: number;
    attemptedCalls?: string[];
    availableStrategies?: string[];
    remainingExecutionAttempts?: number;
  };
  progress?: GraphProgress;
  llmCalls: number;
};

export function createPlannerNode(deps: {
  privacy: Pick<PrivacyGateway, 'mask' | 'protectEvidence' | 'setDestination' | 'allowValues' | 'invoke'> &
    Partial<Pick<PrivacyGateway, 'protectConversationHistory' | 'protectConversationSources'>> &
    Partial<Pick<PrivacyGateway, 'setExecutionStage'>>;
  model?: PlannerModel;
  onUsage?: (record: GraphUsage) => Promise<void> | void;
  onDiagnostic?: (diagnostic: {
    requestId: string;
    tenantId: string;
    availableToolIds: string[];
    selectedOperation: string;
    selectedToolId?: string;
    schemaValidationOutcome: string;
  }) => Promise<void> | void;
}) {
  return async (state: PlannerState) => {
    deps.privacy.setExecutionStage?.('planner');
    deps.privacy.setDestination(state.runtime.planner);
    await state.progress?.('stage', {
      stage: 'planning',
      status: 'in_progress',
      message: 'Planning authorized evidence retrieval',
    });
    const boundedHistory = boundedConversationContext(state.history, 8, 3000);
    const conversation = deps.privacy.protectConversationHistory?.(boundedHistory, 'planner', state.catalog) ?? boundedHistory.map((turn) => ({ role: turn.role, content: deps.privacy.mask(turn.content, { classification: 'UNKNOWN', source: 'conversation' }) }));
    const maskedMessage = state.message;
    const catalog = state.catalog.map(({ id, description, input, output }) => ({
      id,
      description,
      input,
      ...(output ? { output } : {}),
    }));
    deps.privacy.allowValues([
      ...state.catalog.map((tool) => tool.id),
      ...(state.toolEvidence ?? []).map((item) => item.toolId),
      ...(state.pendingToolCall?.toolId ? [state.pendingToolCall.toolId] : []),
    ]);
    const selection = state.previousSelection ?? null;
    const previousContext = state.previousContext ?? {};
    const maskedSelection = JSON.stringify(selection);
    const maskedPreviousContext = JSON.stringify({
      ...previousContext,
      sources: deps.privacy.protectConversationSources?.(previousContext.sources ?? [], 'planner') ?? [],
    });
    const pendingToolCall = state.pendingToolCall
      ? {
          ...state.pendingToolCall,
          args: state.pendingToolCall.args,
        }
      : null;
    const compatibleToolEvidence = (state.toolEvidence ?? [])
      .filter((evidence) =>
        state.catalog.some((tool) => tool.id === evidence.toolId && tool.version === evidence.version),
      )
      .map(({ toolId, version, input, inputSchema, data, outputSchema, capturedAt, classification }) => ({
        toolId,
        version,
        input: deps.privacy.protectEvidence(input, inputSchema, { source: 'registered-tool', classification }),
        inputSchema,
        capturedAt,
        outputSchema,
        data: deps.privacy.protectEvidence(data, outputSchema, { source: 'registered-tool', classification }),
      }));
    const prompt = buildPlannerPrompt({
      catalog,
      compatibleToolEvidence,
      pendingToolCall,
      recoveryContext: state.recoveryContext,
      conversation,
      priorSelection: maskedSelection,
      priorContext: maskedPreviousContext,
      memories: state.memories.map((memory) => ({
        category: memory.category,
        content: deps.privacy.mask(memory.content, { classification: 'UNKNOWN', source: 'conversation' }),
      })),
      message: maskedMessage,
    });
    const method = structuredOutputMethod(state.runtime.planner);
    const model = (deps.model ?? createLangGraphModel(state.runtime.planner)).withStructuredOutput(
      planSchema,
      { ...(method ? { method } : {}), strict: false, includeRaw: true },
    );
    const startedAt = performance.now();
    let candidate: unknown;
    try {
      const rawOutput: any = await deps.privacy.invoke(
        model,
        [
          new SystemMessage(PLANNER_SYSTEM_PROMPT),
          new HumanMessage(prompt),
        ],
        { signal: state.signal },
        'planner',
        state.runtime.planner,
      );
      candidate = rawOutput?.parsed ?? rawOutput;
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'PLANNER',
        usage: normalizeUsage(rawOutput?.raw?.usage_metadata),
        latencyMs: performance.now() - startedAt,
        status: 'success',
      });
    } catch (error) {
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'PLANNER',
        latencyMs: performance.now() - startedAt,
        status: 'failed',
        error,
      });
      throw error;
    }
    const parsed = planSchema.safeParse(candidate);
    const plan = parsed.success
      ? parsed.data
      : {
          operation: 'clarify' as const,
          reply: 'I could not safely select an available capability. Please clarify your request.',
        };
    await deps.onDiagnostic?.({
      requestId: state.requestId,
      tenantId: state.principal.tenantId,
      availableToolIds: state.catalog.map((tool) => tool.id),
      selectedOperation: plan.operation,
      ...(plan.operation === 'registered_tool' && plan.toolId ? { selectedToolId: plan.toolId } : {}),
      schemaValidationOutcome: parsed.success ? 'valid' : 'invalid',
    });
    if (!parsed.success) throw new AgentRequestFailure('INVALID_MODEL_OUTPUT');
    const selectedToolIds =
      plan.operation === 'registered_tool'
        ? [plan.toolId]
        : plan.operation === 'sequence'
          ? (plan.steps ?? [])
              .filter((step) => step.operation === 'registered_tool')
              .map((step) => step.toolId)
          : [];
    if (plan.operation === 'registered_tool' && !plan.toolId)
      throw new AgentRequestFailure('INVALID_MODEL_OUTPUT');
    if (selectedToolIds.some((id) => !id || !state.catalog.some((tool) => tool.id === id)))
      throw new CustomToolError('TOOL_UNAVAILABLE');
    if (plan.operation === 'sequence' && !plan.steps) throw new AgentRequestFailure('INVALID_MODEL_OUTPUT');
    await state.progress?.('stage', {
      stage: 'planning',
      status: 'completed',
      message: 'Evidence plan ready',
    });
    return { plan, llmCalls: state.llmCalls + 1 };
  };
}
