import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';
import type { RuntimeModelSnapshot } from '../../llm-admin/runtime-model.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { StructuredSelection } from '../conversation/structured-selection.js';
import type { GraphProgress, GraphUsage, RouterModel } from './graph-model-types.js';
import { structuredOutputMethod } from '../../llm-admin/model-capabilities.js';
import { boundedConversationContext } from './retrieval-policy.js';
import { createLangGraphModel } from './model-factory.js';
import { normalizeUsage } from './graph-usage.js';
import { buildRouterPrompt, ROUTER_SYSTEM_PROMPT } from './agent-prompts.js';
import type { CachedToolEvidence, ToolCatalogEntry } from '../tools/tool-registry.js';
import type { PrivacyGateway } from '../../privacy/privacy-gateway.js';
import {
  type AgentErrorCategory,
  AgentRequestFailure,
  classifyProviderError,
  safeAgentFailure,
  safeProviderErrorIdentifiers,
  safeUpstreamHttpStatus,
} from './provider-errors.js';

export const routeSchema = z.object({
  route: z.enum(['conversation', 'workspace']),
  contextRelevant: z.boolean(),
  rationale: z.string().max(300).optional(),
});
type RouterPhase =
  | 'progress-start'
  | 'catalog-loading'
  | 'context-preparation'
  | 'model-construction'
  | 'structured-output-setup'
  | 'model-invocation'
  | 'response-validation'
  | 'usage-tracking'
  | 'progress-completion';

function relevantCatalog(catalog: ToolCatalogEntry[]) {
  // The router needs only enough metadata to understand tool availability.
  // Keep every authorized ID discoverable; budget catalog volume upstream.
  return catalog.map((tool) => ({ ...tool, description: tool.description.slice(0, 500), input: {} }));
}

export type RouterState = {
  message: string;
  history: import('./graph-model-types.js').GraphTurn[];
  previousSelection?: StructuredSelection;
  previousContext?: {
    summary?: string;
    entities?: string[];
    sources?: Array<{ documentId?: string; documentVersionId?: string; privacyClassification?: string; filename: string; sourceRef: string }>;
  };
  toolEvidence?: CachedToolEvidence[];
  principal: AuthPrincipal;
  signal: AbortSignal;
  requestId: string;
  runtime: { router: RuntimeModelSnapshot };
  progress?: GraphProgress;
  llmCalls: number;
};

export function createSemanticRouter(deps: {
  catalog: (principal: AuthPrincipal) => Promise<ToolCatalogEntry[]>;
  privacy: Pick<PrivacyGateway, 'mask' | 'protectEvidence' | 'setDestination' | 'allowValues' | 'invoke'> &
    Partial<Pick<PrivacyGateway, 'protectConversationHistory' | 'protectConversationSources'>> &
    Partial<Pick<PrivacyGateway, 'setExecutionStage'>>;
  model?: RouterModel;
  onUsage?: (record: GraphUsage) => Promise<void> | void;
}) {
  const PHASE_FAILURE: Record<RouterPhase, { category: AgentErrorCategory; retryable: boolean }> = {
    'progress-start': { category: 'ROUTER_FAILED', retryable: false },
    'catalog-loading': { category: 'TOOL_CATALOG_FAILED', retryable: true },
    'context-preparation': { category: 'ROUTER_FAILED', retryable: false },
    'model-construction': { category: 'MODEL_CONFIGURATION_FAILED', retryable: false },
    'structured-output-setup': { category: 'MODEL_CONFIGURATION_FAILED', retryable: false },
    'model-invocation': { category: 'ROUTER_FAILED', retryable: false },
    'response-validation': { category: 'INVALID_MODEL_OUTPUT', retryable: false },
    'usage-tracking': { category: 'ROUTER_FAILED', retryable: false },
    'progress-completion': { category: 'ROUTER_FAILED', retryable: false },
  };
  return async (state: RouterState) => {
    deps.privacy.setExecutionStage?.('router');
    deps.privacy.setDestination(state.runtime.router);
    const logFailure = (phase: RouterPhase, error: unknown, startedAt: number, codeFallback: string) => {
      const providerFailure = classifyProviderError(error);
      const agentFailure = safeAgentFailure(error);
      const errorName =
        error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(error.name) ? error.name : 'Error';
      console.error(
        JSON.stringify({
          event: 'semantic_router_failure',
          requestId: state.requestId,
          phase,
          provider: state.runtime.router.provider,
          model: state.runtime.router.model,
          errorName,
          errorCode: agentFailure?.code ?? providerFailure?.code ?? codeFallback,
          httpStatus: safeUpstreamHttpStatus(error) ?? providerFailure?.httpStatus ?? null,
          providerError: safeProviderErrorIdentifiers(error),
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        }),
      );
    };
    const phase = async <T>(name: RouterPhase, operation: () => T | Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      try {
        return await operation();
      } catch (error) {
        const existing = safeAgentFailure(error);
        const phaseFailure = PHASE_FAILURE[name];
        const category = existing?.code ?? phaseFailure.category;
        const retryable = existing?.retryable ?? phaseFailure.retryable;
        logFailure(name, error, startedAt, category);
        throw new AgentRequestFailure(category, {
          requestId: state.requestId,
          retryable,
          ...(existing?.retryAfterMs !== undefined ? { retryAfterMs: existing.retryAfterMs } : {}),
        });
      }
    };
    const reportUsage = async (
      status: 'success' | 'failed',
      startedAt: number,
      error?: unknown,
      usage?: Record<string, unknown>,
    ) => {
      if (!deps.onUsage) return;
      const phaseStartedAt = performance.now();
      try {
        await deps.onUsage({
          requestId: state.requestId,
          role: 'ROUTER',
          ...(usage ? { usage } : {}),
          latencyMs: Math.max(0, performance.now() - startedAt),
          status,
          ...(error ? { error } : {}),
        });
      } catch (trackingError) {
        logFailure('usage-tracking', trackingError, phaseStartedAt, 'USAGE_TRACKING_FAILED');
      }
    };
    let modelInvocationStarted = false;
    let usageAttempted = false;
    let modelStartedAt = 0;
    try {
      await phase('progress-start', () =>
        state.progress?.('stage', {
          stage: 'routing',
          status: 'in_progress',
          message: 'Classifying request intent',
        }),
      );
      const allTools = await phase('catalog-loading', () => deps.catalog(state.principal));
      const catalog = relevantCatalog(allTools);
      const availableToolEvidence = (state.toolEvidence ?? [])
        .filter((evidence) => {
          const age = Date.now() - Date.parse(evidence.capturedAt);
          return (
            age >= -60_000 &&
            age <= 30 * 60_000 &&
            catalog.some((tool) => tool.id === evidence.toolId && tool.version === evidence.version)
          );
        })
        .slice(-4);
      deps.privacy.allowValues([
        ...catalog.map((tool) => tool.id),
        ...availableToolEvidence.map((item) => item.toolId),
      ]);
      const prompt = await phase('context-preparation', () => {
        const boundedHistory = boundedConversationContext(state.history, 8, 3000);
        const maskedHistory = deps.privacy.protectConversationHistory?.(boundedHistory, 'router', catalog) ?? boundedHistory.map((turn) => ({ role: turn.role, content: deps.privacy.mask(turn.content, { classification: 'UNKNOWN', source: 'conversation' }) }));
        const context = JSON.stringify({
          activeSelection: state.previousSelection ?? null,
          previousSummary: state.previousContext?.summary ?? '',
          previousEntities: state.previousContext?.entities ?? [],
          previousSources: deps.privacy.protectConversationSources?.(state.previousContext?.sources ?? [], 'router') ?? [],
        });
        const availableTools = catalog.map(({ id, description }) => ({
          id,
          description,
        }));
        const priorToolEvidence = availableToolEvidence.map(
          ({ toolId, version, input, inputSchema, data, outputSchema, classification }) => ({
            toolId,
            version,
            input: deps.privacy.protectEvidence(input, inputSchema, { source: 'registered-tool', classification }),
            data: deps.privacy.protectEvidence(data, outputSchema, { source: 'registered-tool', classification }),
          }),
        );
        return buildRouterPrompt({ request: state.message, history: maskedHistory, context, priorToolEvidence, tools: availableTools });
      });
      const model = await phase(
        'model-construction',
        () => deps.model ?? createLangGraphModel(state.runtime.router),
      );
      const method = structuredOutputMethod(state.runtime.router);
      const structuredModel = await phase('structured-output-setup', () =>
        model.withStructuredOutput(routeSchema, {
          ...(method ? { method } : {}),
          strict: false,
          includeRaw: true,
        }),
      );
      modelStartedAt = performance.now();
      modelInvocationStarted = true;
      const rawOutput: any = await phase('model-invocation', () =>
        deps.privacy.invoke(
          structuredModel,
          [
            new SystemMessage(ROUTER_SYSTEM_PROMPT),
            new HumanMessage(prompt),
          ],
          { signal: state.signal },
          'router',
          state.runtime.router,
        ),
      );
      const parsed = await phase('response-validation', () => {
        const result = routeSchema.safeParse(rawOutput?.parsed ?? rawOutput);
        if (!result.success) throw new AgentRequestFailure('INVALID_MODEL_OUTPUT');
        return result;
      });
      usageAttempted = true;
      await reportUsage('success', modelStartedAt, undefined, normalizeUsage(rawOutput?.raw?.usage_metadata));
      await phase('progress-completion', () =>
        state.progress?.('stage', {
          stage: 'routing',
          status: 'completed',
          message: 'Request route selected',
        }),
      );
      return {
        route: parsed.data.route,
        contextRelevant: parsed.data.contextRelevant,
        previousContext: parsed.data.contextRelevant ? state.previousContext : undefined,
        previousSelection: parsed.data.contextRelevant ? state.previousSelection : undefined,
        toolEvidence: parsed.data.contextRelevant ? availableToolEvidence : [],
        catalog,
        llmCalls: state.llmCalls + 1,
      };
    } catch (error) {
      if (modelInvocationStarted && !usageAttempted) {
        usageAttempted = true;
        await reportUsage('failed', modelStartedAt, error);
      }
      throw error;
    }
  };
}
