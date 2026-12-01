import { ChatOpenAI } from '@langchain/openai';
import { modelEndpoint, type RuntimeModelSnapshot } from '../../llm-admin/runtime-model.js';
import { modelSupportsTemperature, requiresOpenAIResponsesApi } from '../../llm-admin/model-capabilities.js';
import type { LlmProvider } from '../../llm-admin/llm-admin.types.js';
import { LLM_PROVIDERS, PROVIDER_DESCRIPTORS } from '../../llm-admin/provider-registry.js';

export type LangGraphProvider = LlmProvider;

export function langGraphModelOptions(snapshot: RuntimeModelSnapshot) {
  if (!(LLM_PROVIDERS as readonly string[]).includes(snapshot.provider))
    throw new Error('INVALID_MODEL_PROVIDER');
  const provider = PROVIDER_DESCRIPTORS[snapshot.provider as keyof typeof PROVIDER_DESCRIPTORS];
  if (!snapshot.model?.trim()) throw new Error('INVALID_MODEL_ID');
  if (provider.category === 'cloud' && !snapshot.apiKey?.trim())
    throw new Error('ACTIVE_MODEL_UNAVAILABLE');
  if (
    snapshot.maxOutputTokens !== undefined &&
    (!Number.isSafeInteger(snapshot.maxOutputTokens) || snapshot.maxOutputTokens <= 0)
  )
    throw new Error('INVALID_RUNTIME_OUTPUT_TOKEN_LIMIT');
  const temperature = snapshot.temperature ?? 0;
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)
    throw new Error('INVALID_RUNTIME_TEMPERATURE');

  const baseURL = modelEndpoint(snapshot.provider);
  const model = snapshot.model.replace(new RegExp(`^${snapshot.provider}/`), '');
  return {
    model,
    apiKey: snapshot.apiKey ?? ('apiKeyFallback' in provider ? provider.apiKeyFallback : undefined),
    ...(baseURL ? { configuration: { baseURL } } : {}),
    ...(requiresOpenAIResponsesApi(snapshot) ? { useResponsesApi: true } : {}),
    timeout: snapshot.requestTimeoutMs ?? 120_000,
    maxRetries: 0,
    ...(modelSupportsTemperature(snapshot) ? { temperature } : {}),
    streamUsage: provider.streamUsage,
    ...(provider.supportsThinkOption ? { modelKwargs: { think: snapshot.ollamaThink } } : {}),
    ...(snapshot.maxOutputTokens ? { maxTokens: snapshot.maxOutputTokens } : {}),
  };
}

/** Single provider adapter used by the Router, Planner, and Answer roles. */
export function createLangGraphModel(snapshot: RuntimeModelSnapshot) {
  return new ChatOpenAI(langGraphModelOptions(snapshot));
}
