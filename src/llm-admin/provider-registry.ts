import { config } from '../config.js';
import { LLM_PROVIDER } from './llm-admin.constants.js';

export const supportsOpenAITools = (id: string) => /^(gpt-(?:4o|4\.1|5(?:\.\d+)?|6(?:\.\d+)?)(?:-|$)|o[34](?:-|$))/i.test(id);

export type ProviderDescriptor = {
  category: 'local' | 'cloud';
  displayName: string;
  settingsOrder: number;
  credentialEnv?: string;
  apiKeyFallback?: string;
  endpoint: () => string | undefined;
  streamUsage: boolean;
  supportsThinkOption: boolean;
  modelPolicy?: {
    supportsTemperature?: (modelId: string) => boolean;
    supportsTools?: (modelId: string) => boolean;
    structuredOutputMethod?: 'jsonSchema' | 'functionCalling' | 'jsonMode';
    requiresResponsesApi?: (modelId: string) => boolean;
  };
  manualModel?: { pattern: RegExp; error: string; defaults: { available: boolean | 'credential'; compatible?: boolean } };
  credentialTest?: (key: string) => { url: string; headers: Record<string, string> };
  probeModel: (modelId: string, apiKey?: string) => Promise<{ available: boolean; compatible?: boolean; detail: string }>;
};

export const PROVIDER_DESCRIPTORS = {
  [LLM_PROVIDER.OLLAMA]: {
    category: 'local',
    displayName: 'ollama',
    settingsOrder: 4,
    credentialEnv: undefined,
    apiKeyFallback: 'local-ollama',
    endpoint: () => `${config.ollamaUrl.replace(/\/+$/, '')}/v1`,
    streamUsage: true,
    supportsThinkOption: true,
    probeModel: async (modelId) => {
      const response = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/tags`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      const available = response.ok && (((await response.json()) as any).models ?? []).some((model: any) => model.name === modelId);
      return { available, detail: available ? 'installed' : 'not-installed' };
    },
  },
  [LLM_PROVIDER.GOOGLE]: {
    category: 'cloud',
    displayName: 'gemini',
    settingsOrder: 1,
    credentialEnv: 'GEMINI_API_KEY',
    manualModel: { pattern: /^(google\/)?[A-Za-z0-9._-]+$/, error: 'INVALID_GEMINI_MODEL_ID', defaults: { available: 'credential' } },
    credentialTest: (key: string) => ({ url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers: { 'x-goog-api-key': key } }),
    endpoint: () => 'https://generativelanguage.googleapis.com/v1beta/openai/',
    streamUsage: false,
    supportsThinkOption: false,
    probeModel: async (_modelId, apiKey) => ({ available: Boolean(apiKey), detail: apiKey ? 'credential-configured' : 'credential-missing' }),
  },
  [LLM_PROVIDER.OPENAI]: {
    category: 'cloud',
    displayName: 'openai',
    settingsOrder: 3,
    credentialEnv: 'OPENAI_API_KEY',
    manualModel: { pattern: /^(gpt-[A-Za-z0-9._-]+|o[134](?:-[A-Za-z0-9._-]+)?)$/, error: 'INVALID_OPENAI_MODEL_ID', defaults: { available: false, compatible: false } },
    credentialTest: (key: string) => ({ url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${key}` } }),
    endpoint: () => undefined,
    streamUsage: true,
    supportsThinkOption: false,
    modelPolicy: {
      supportsTemperature: (modelId) => !/^(?:o[1-9](?:-|$)|gpt-[5-9](?:\.\d+)?-(?:luna|sol|terra|astra|codex|reasoning)(?:-|$))/i.test(modelId),
      supportsTools: supportsOpenAITools,
      structuredOutputMethod: 'functionCalling',
      requiresResponsesApi: (modelId) => /^gpt-6(?:\.|-(?!chat))/i.test(modelId),
    },
    probeModel: async (modelId, apiKey) => {
      if (!apiKey) return { available: false, compatible: false, detail: 'credential-missing' };
      const response = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(modelId)}`, {
        headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8000),
      });
      const available = response.ok;
      const compatible = available && supportsOpenAITools(modelId);
      return { available, compatible, detail: !available ? 'not-available' : compatible ? 'available' : 'unsupported-capabilities' };
    },
  },
  [LLM_PROVIDER.OPENROUTER]: {
    category: 'cloud',
    displayName: 'openrouter',
    settingsOrder: 2,
    credentialEnv: 'OPENROUTER_API_KEY',
    credentialTest: (key: string) => ({ url: 'https://openrouter.ai/api/v1/auth/key', headers: { authorization: `Bearer ${key}` } }),
    endpoint: () => 'https://openrouter.ai/api/v1',
    streamUsage: true,
    supportsThinkOption: false,
    modelPolicy: { supportsTemperature: () => false },
    probeModel: async (modelId) => {
      const response = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(8000) });
      const data = response.ok ? ((await response.json()) as any) : null;
      const available = Boolean(data?.data?.some((model: any) => model.id === modelId &&
        (model.id.endsWith(':free') || (Number(model.pricing?.prompt) === 0 && Number(model.pricing?.completion) === 0))));
      return { available, detail: available ? 'listed-free' : 'not-listed-free' };
    },
  },
} as const satisfies Record<string, ProviderDescriptor>;

export type ProviderId = keyof typeof PROVIDER_DESCRIPTORS;
export type CloudProvider = {
  [Provider in ProviderId]: (typeof PROVIDER_DESCRIPTORS)[Provider]['category'] extends 'cloud' ? Provider : never;
}[ProviderId];
export const LLM_PROVIDERS = Object.keys(PROVIDER_DESCRIPTORS) as ProviderId[];
export const CLOUD_PROVIDERS = (Object.keys(PROVIDER_DESCRIPTORS) as ProviderId[]).filter(
  (provider) => PROVIDER_DESCRIPTORS[provider].category === 'cloud',
) as CloudProvider[];
