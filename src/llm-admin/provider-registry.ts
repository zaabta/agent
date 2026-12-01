import { config } from '../config.js';
import { LLM_PROVIDER } from './llm-admin.constants.js';

export const PROVIDER_DESCRIPTORS = {
  [LLM_PROVIDER.OLLAMA]: {
    category: 'local',
    credentialEnv: undefined,
    apiKeyFallback: 'local-ollama',
    endpoint: () => `${config.ollamaUrl.replace(/\/+$/, '')}/v1`,
    streamUsage: true,
    supportsThinkOption: true,
  },
  [LLM_PROVIDER.GOOGLE]: {
    category: 'cloud',
    credentialEnv: 'GEMINI_API_KEY',
    endpoint: () => 'https://generativelanguage.googleapis.com/v1beta/openai/',
    streamUsage: false,
    supportsThinkOption: false,
  },
  [LLM_PROVIDER.OPENAI]: {
    category: 'cloud',
    credentialEnv: 'OPENAI_API_KEY',
    endpoint: () => undefined,
    streamUsage: true,
    supportsThinkOption: false,
  },
  [LLM_PROVIDER.OPENROUTER]: {
    category: 'cloud',
    credentialEnv: 'OPENROUTER_API_KEY',
    endpoint: () => 'https://openrouter.ai/api/v1',
    streamUsage: true,
    supportsThinkOption: false,
  },
} as const;

export type ProviderId = keyof typeof PROVIDER_DESCRIPTORS;
export type CloudProvider = {
  [Provider in ProviderId]: (typeof PROVIDER_DESCRIPTORS)[Provider]['category'] extends 'cloud' ? Provider : never;
}[ProviderId];
export const LLM_PROVIDERS = Object.keys(PROVIDER_DESCRIPTORS) as ProviderId[];
export const CLOUD_PROVIDERS = (Object.keys(PROVIDER_DESCRIPTORS) as ProviderId[]).filter(
  (provider) => PROVIDER_DESCRIPTORS[provider].category === 'cloud',
) as CloudProvider[];
