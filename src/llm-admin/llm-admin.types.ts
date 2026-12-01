import type { CLOUD_PROVIDERS, LLM_PROVIDERS } from './provider-registry.js';
import type { LLM_ROLES } from './llm-admin.constants.js';

export type LlmProvider = (typeof LLM_PROVIDERS)[number];
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];
export type LlmRole = (typeof LLM_ROLES)[number];
