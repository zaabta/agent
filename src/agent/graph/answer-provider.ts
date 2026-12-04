import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';
import type { RuntimeModelSnapshot } from '../../llm-admin/runtime-model.js';
import type { AgentEvidencePackage, EvidenceReferenceBinding } from './evidence.js';
import type { AgentPlan } from './planner-node.js';
import { createLangGraphModel } from './model-factory.js';
import { ANSWER_SYSTEM_PROMPT } from './agent-prompts.js';
import { normalizeUsage } from './graph-usage.js';
import { buildAnswerPrompt, renderDeterministicAnswer } from './answer-strategies.js';
import { structuredOutputMethod } from '../../llm-admin/model-capabilities.js';
import type { AnswerModel, GraphProgress, GraphUsage } from './graph-model-types.js';
import type { ToolCatalogEntry } from '../tools/tool-registry.js';
import type { PrivacyGateway } from '../../privacy/privacy-gateway.js';
import { safeAgentFailure } from './provider-errors.js';

export type AnswerProviderState = {
  route: 'conversation' | 'workspace';
  plan?: AgentPlan;
  evidenceReadiness: 'authorized' | 'no-evidence' | 'invalid';
  evidence?: AgentEvidencePackage;
  bindings: EvidenceReferenceBinding[];
  message: string;
  history: import('./graph-model-types.js').GraphTurn[];
  memories: Array<{ category: string; content: string }>;
  catalog: ToolCatalogEntry[];
  answerStrategy?: string;
  sourceLimitations?: string[];
  pendingToolCall?: { missingFields: string[] } | null;
  signal: AbortSignal;
  requestId: string;
  runtime: { answer: RuntimeModelSnapshot };
  llmCalls: number;
  progress?: GraphProgress;
};

async function generateUserFacingMessage(
  deps: {
    privacy: Pick<PrivacyGateway, 'protectEvidence' | 'setDestination' | 'allowValues' | 'invoke' | 'assertDocumentDisclosure'> &
      Partial<Pick<PrivacyGateway, 'protectConversationHistory'>> &
      Partial<Pick<PrivacyGateway, 'setExecutionStage'>>;
    model?: AnswerModel;
    onUsage?: (record: GraphUsage) => Promise<void> | void;
  },
  state: AnswerProviderState,
  prompt: string,
  fallback: string,
): Promise<{ text: string; llmCalls: number }> {
  const schema = z.object({ reply: z.string().min(1).max(1000) });
  const startedAt = performance.now();
  try {
    const model = (deps.model ?? createLangGraphModel(state.runtime.answer)).withStructuredOutput(schema, {
      strict: false,
      includeRaw: true,
    });
    const result: any = await deps.privacy.invoke(
      model,
      [
        new SystemMessage(ANSWER_SYSTEM_PROMPT),
        new HumanMessage(prompt),
      ],
      { signal: state.signal },
      'clarification',
      state.runtime.answer,
    );
    if (!result?.parsed || !schema.safeParse(result.parsed).success)
      throw new Error('ANSWER_MESSAGE_INVALID');
    await deps.onUsage?.({
      requestId: state.requestId,
      role: 'ANSWER',
      usage: normalizeUsage(result.raw?.usage_metadata),
      latencyMs: performance.now() - startedAt,
      status: 'success',
    });
    return { text: result.parsed.reply, llmCalls: 1 };
  } catch (error) {
    const failure = safeAgentFailure(error);
    if (failure && ['PRIVACY_BLOCKED', 'MASKING_FAILED', 'INVALID_PRIVACY_REFERENCE'].includes(failure.code))
      throw error;
    await deps.onUsage?.({
      requestId: state.requestId,
      role: 'ANSWER',
      latencyMs: performance.now() - startedAt,
      status: 'failed',
      error,
    });
    return { text: fallback, llmCalls: 0 };
  }
}

export function createAnswerProvider(deps: {
  privacy: Pick<PrivacyGateway, 'mask' | 'protectEvidence' | 'setDestination' | 'allowValues' | 'invoke' | 'assertDocumentDisclosure'> &
    Partial<Pick<PrivacyGateway, 'protectConversationHistory'>> &
    Partial<Pick<PrivacyGateway, 'setExecutionStage'>>;
  model?: AnswerModel;
  onUsage?: (record: GraphUsage) => Promise<void> | void;
}) {
  return async (state: AnswerProviderState) => {
    deps.privacy.setExecutionStage?.('answer_provider');
    deps.privacy.setDestination(state.runtime.answer);
    await state.progress?.('stage', {
      stage: 'answer_provider',
      status: 'in_progress',
      message: 'Generating structured answer',
    });
    const plan = state.plan ?? { operation: 'respond' as const };
    if (plan.operation === 'clarify') {
      const reply = plan.reply ?? 'Please clarify what you would like me to do.';
      await state.progress?.('stage', {
        stage: 'answer_provider',
        status: 'completed',
        message: 'Clarification response ready',
      });
      await state.progress?.('clarification_required', {
        question: reply,
        missingFields: state.pendingToolCall?.missingFields ?? [],
      });
      return {
        claims: [{ text: reply, evidenceIds: [] }],
        missingInformation: [],
        outcome: 'clarification' as const,
      };
    }
    if (state.route === 'workspace' && state.evidenceReadiness === 'no-evidence') {
      await state.progress?.('stage', {
        stage: 'answer_provider',
        status: 'completed',
        message: 'No evidence available',
      });
      const fallback = state.sourceLimitations?.some((item) => item.includes('specifically requested file'))
        ? 'The specifically requested file returned no relevant authorized evidence, so I cannot answer from it. I did not substitute another source.'
        : state.sourceLimitations?.length
          ? 'I could not retrieve enough evidence from the authorized workspace sources because a required source was unavailable. I did not infer an answer.'
          : 'I could not find enough evidence in the authorized workspace sources to answer this question. The available evidence does not establish the requested comparison.';
      const reply = await generateUserFacingMessage(
        deps,
        state,
        `No validated evidence supports an answer yet, and no further retrieval will run during this turn. Briefly explain the limitation in the user's language. Do not promise future work or ask the user to fix system, authentication, permission, or network problems. Do not make factual claims about the requested data.\nRequest: ${state.message}\nConversation: ${JSON.stringify(deps.privacy.protectConversationHistory?.(state.history.slice(-8), 'answer', state.catalog) ?? state.history.slice(-8).map((turn) => ({ role: turn.role, content: deps.privacy.mask(turn.content, { classification: 'UNKNOWN', source: 'conversation' }) })))}\nSource limitations: ${JSON.stringify((state.sourceLimitations ?? []).map((value) => value))}\nAuthorized capabilities: ${JSON.stringify(state.catalog.map(({ id, description }) => ({ id, description: description })))}`,
        fallback,
      );
      return {
        claims: [{ text: reply.text, evidenceIds: [] }],
        missingInformation: [],
        outcome: 'empty' as const,
        ...(reply.llmCalls ? { llmCalls: state.llmCalls + reply.llmCalls } : {}),
      };
    }
    const items = (state.evidence?.items ?? []).filter((item) => item.type !== 'conversation-context');
    const deterministic = renderDeterministicAnswer(state.answerStrategy, items);
    if (deterministic) {
      await state.progress?.('stage', {
        stage: 'answer_provider',
        status: 'completed',
        message: 'Structured answer ready',
      });
      return deterministic;
    }
    const evidenceIds = items.map((item) => item.id);
    deps.privacy.allowValues([
      ...evidenceIds,
      ...items.flatMap((item) => (item.type === 'registered-tool' ? [item.toolId] : [])),
      ...state.bindings.flatMap((binding) => (binding.toolId ? [binding.toolId] : [])),
    ]);
    const claimSchema = z.object({
      claims: z
        .array(
          z.object({
            text: z.string().min(1).max(4000),
            evidenceIds: z
              .array(evidenceIds.length ? z.enum(evidenceIds as [string, ...string[]]) : z.string().max(0))
              .min(state.route === 'workspace' ? 1 : 0)
              .max(8),
          }),
        )
        .max(32),
      missingInformation: z.array(z.string().max(500)).max(8),
    });
    const promptStrategy = buildAnswerPrompt(state.route, {
      message: state.message,
      history: deps.privacy.protectConversationHistory?.(state.history, 'answer', state.catalog) ?? state.history.map((turn) => ({ role: turn.role, content: deps.privacy.mask(turn.content, { classification: 'UNKNOWN', source: 'conversation' }) })),
      memories: state.memories,
      catalog: state.catalog,
      items,
      bindings: state.bindings,
      privacy: deps.privacy,
    });
    const sourceLimitations = state.sourceLimitations ?? [];
    const prompt = sourceLimitations.length
      ? `${promptStrategy.prompt}\nSource limitations: ${JSON.stringify(sourceLimitations.map((value) => value))}\nYou may answer facts directly supported by retrieved passages with citations, but do not present partial retrieval as a complete document summary or document-wide count. Clearly state when coverage is incomplete.`
      : promptStrategy.prompt;
    for (const item of items)
      if (item.type === 'document') deps.privacy.assertDocumentDisclosure(item.privacyClassification, item.citation.documentId, 'answer');
    const method = structuredOutputMethod(state.runtime.answer);
    const model = (deps.model ?? createLangGraphModel(state.runtime.answer)).withStructuredOutput(
      claimSchema,
      { ...(method ? { method } : {}), strict: false, includeRaw: true },
    );
    const startedAt = performance.now();
    try {
      const result: any = await deps.privacy.invoke(
        model,
        [new SystemMessage(promptStrategy.system), new HumanMessage(prompt)],
        { signal: state.signal },
        'answer',
        state.runtime.answer,
      );
      if (!result?.parsed || !claimSchema.safeParse(result.parsed).success)
        throw new Error('ANSWER_GENERATION_INVALID');
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'ANSWER',
        usage: normalizeUsage(result.raw?.usage_metadata),
        latencyMs: performance.now() - startedAt,
        status: 'success',
      });
      await state.progress?.('stage', {
        stage: 'answer_provider',
        status: 'completed',
        message: 'Structured answer ready',
      });
      return {
        claims: result.parsed.claims,
        missingInformation: result.parsed.missingInformation,
        llmCalls: state.llmCalls + 1,
        outcome: 'success' as const,
      };
    } catch (error) {
      const failure = safeAgentFailure(error);
      console.error('[AnswerProvider] FAILED', {
        requestId: state.requestId,
        stage: 'answer_provider',
        errorCategory: failure?.code ?? (error instanceof Error ? error.name : 'UNKNOWN_ERROR'),
      });
      await deps.onUsage?.({
        requestId: state.requestId,
        role: 'ANSWER',
        latencyMs: performance.now() - startedAt,
        status: 'failed',
        error,
      });
      throw error;
    }
  };
}
