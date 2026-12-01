import type { RuntimeModelSnapshot } from './runtime-model.js';
import { PROVIDER_DESCRIPTORS, type ProviderDescriptor } from './provider-registry.js';
import { LLM_PROVIDER } from './llm-admin.constants.js';

export type StructuredOutputMethod = 'jsonSchema' | 'functionCalling' | 'jsonMode';

const descriptor = (model: RuntimeModelSnapshot): ProviderDescriptor | undefined =>
  Object.hasOwn(PROVIDER_DESCRIPTORS, model.provider)
    ? PROVIDER_DESCRIPTORS[model.provider as keyof typeof PROVIDER_DESCRIPTORS] as ProviderDescriptor
    : undefined;

export function openAIModelSupportsTemperature(modelId: string): boolean {
  return PROVIDER_DESCRIPTORS[LLM_PROVIDER.OPENAI].modelPolicy?.supportsTemperature?.(modelId) ?? true;
}

export function modelSupportsTemperature(model: RuntimeModelSnapshot): boolean {
  const metadata = model.capabilities?.temperature;
  if (typeof metadata === 'boolean') return metadata;
  const policy = descriptor(model)?.modelPolicy?.supportsTemperature;
  return policy ? policy(model.model.replace(new RegExp(`^${model.provider}/`), '')) : true;
}

/**
 * OpenAI's current model registry advertises tool calling for compatible GPT models,
 * while some newer models reject Chat Completions `response_format` JSON Schema.
 * Explicit per-model registry metadata takes precedence over this provider default.
 */
export function structuredOutputMethod(model: RuntimeModelSnapshot): StructuredOutputMethod | undefined {
  const configured = model.capabilities?.structuredOutputMethod;
  if (configured === 'jsonSchema' || configured === 'functionCalling' || configured === 'jsonMode')
    return configured;
  return descriptor(model)?.modelPolicy?.structuredOutputMethod;
}

/** LangChain's current auto-detection does not yet route GPT-6 reasoning models through Responses. */
export function requiresOpenAIResponsesApi(model: RuntimeModelSnapshot): boolean {
  const requiresForModel = descriptor(model)?.modelPolicy?.requiresResponsesApi;
  if (!requiresForModel) return false;
  const configured = model.capabilities?.apiProtocol;
  if (configured === 'chatCompletions') return false;
  if (configured === 'responses') return true;
  const modelId = model.model.replace(/^openai\//, '');
  return requiresForModel(modelId);
}
