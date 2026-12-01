import type { PrismaService } from '../prisma/prisma.service.js';
import { config } from '../config.js';
import { effectiveCredential, type CloudProvider } from './provider-credentials.js';
import { LLM_ROLE } from './llm-admin.constants.js';
import { CLOUD_PROVIDERS, PROVIDER_DESCRIPTORS } from './provider-registry.js';
import type { LlmRole } from './llm-admin.types.js';
export type { LlmRole } from './llm-admin.types.js';

export interface RuntimeModelSnapshot {
  provider: string;
  model: string;
  ollamaThink: boolean;
  apiKey?: string;
  requestTimeoutMs?: number;
  maxOutputTokens?: number;
  maxContextChars?: number;
  maxStreamDurationMs?: number;
  temperature?: number;
  capabilities?: Record<string, unknown>;
  role?: LlmRole;
}
export interface RuntimeModelRolesSnapshot {
  router: RuntimeModelSnapshot;
  planner: RuntimeModelSnapshot;
  answer: RuntimeModelSnapshot;
}
export type RuntimeModelInput = RuntimeModelSnapshot | RuntimeModelRolesSnapshot;

export function modelEndpoint(provider: string): string | undefined {
  return Object.hasOwn(PROVIDER_DESCRIPTORS, provider)
    ? PROVIDER_DESCRIPTORS[provider as keyof typeof PROVIDER_DESCRIPTORS].endpoint()
    : undefined;
}

function configuredOutputTokens(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error('INVALID_RUNTIME_OUTPUT_TOKEN_LIMIT');
  return parsed;
}

/** Read authoritative settings for every logical request; never cache across requests/instances. */
export async function resolveRuntimeModel(prisma: PrismaService): Promise<RuntimeModelSnapshot> {
  return (await resolveRuntimeModels(prisma)).planner;
}

export async function resolveRuntimeModels(prisma: PrismaService): Promise<RuntimeModelRolesSnapshot> {
  const fallback = {
    provider: config.modelProvider,
    model: config.model,
    ollamaThink: config.ollamaThink,
    requestTimeoutMs: config.agentTimeoutMs,
    maxContextChars: config.answerMaxContextChars,
    maxStreamDurationMs: config.answerStreamMaxDurationMs,
  };
  if (!(prisma as any).runtimeSetting || !(prisma as any).registeredModel)
    return {
      router: { ...fallback, role: LLM_ROLE.ROUTER },
      planner: { ...fallback, role: LLM_ROLE.PLANNER },
      answer: { ...fallback, role: LLM_ROLE.ANSWER },
    };
  const rows = await prisma.runtimeSetting.findMany({
    where: {
      key: {
        in: [
          'AGENT_PROVIDER',
          'AGENT_MODEL',
          'OLLAMA_THINK',
          'AGENT_REQUEST_TIMEOUT_MS',
          'ROUTER_PROVIDER',
          'ROUTER_MODEL',
          'PLANNER_PROVIDER',
          'PLANNER_MODEL',
          'ANSWER_PROVIDER',
          'ANSWER_MODEL',
          'PLANNER_MAX_OUTPUT_TOKENS',
          'ANSWER_MAX_OUTPUT_TOKENS',
          'ANSWER_MAX_CONTEXT_CHARS',
          'ANSWER_STREAM_MAX_DURATION_MS',
        ],
      },
    },
  });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const sharedProvider = v.AGENT_PROVIDER ?? config.modelProvider,
    sharedModel = v.AGENT_MODEL ?? config.model;
  const modelLookups = new Map<string, Promise<any>>();
  const credentialLookups = new Map<string, Promise<{ key?: string }>>();
  const make = async (role: LlmRole): Promise<RuntimeModelSnapshot> => {
    const configured = v[`${role}_PROVIDER`] !== undefined && v[`${role}_MODEL`] !== undefined;
    const provider = configured ? v[`${role}_PROVIDER`] : sharedProvider,
      model = configured ? v[`${role}_MODEL`] : sharedModel;
    const modelKey = `${provider}:${model}`;
    const registeredLookup = modelLookups.get(modelKey) ?? prisma.registeredModel.findUnique({
      where: { provider_modelId: { provider, modelId: model } },
    });
    modelLookups.set(modelKey, registeredLookup);
    const registered = await registeredLookup;
    if (
      rows.length &&
      (!registered || !registered.enabled || !registered.available || !registered.compatible)
    )
      throw new Error('ACTIVE_MODEL_UNAVAILABLE');
    const maxOutputTokens = configuredOutputTokens(v[`${role}_MAX_OUTPUT_TOKENS`]);
    const providerMaxOutputTokens = Number((registered?.capabilities as any)?.maxOutputTokens);
    if (
      maxOutputTokens !== undefined &&
      Number.isSafeInteger(providerMaxOutputTokens) &&
      providerMaxOutputTokens > 0 &&
      maxOutputTokens > providerMaxOutputTokens
    )
      throw new Error('OUTPUT_TOKEN_LIMIT_EXCEEDS_MODEL_MAXIMUM');
    const credentialLookup = CLOUD_PROVIDERS.includes(provider as CloudProvider)
      ? credentialLookups.get(provider) ?? effectiveCredential(prisma, provider as CloudProvider)
      : undefined;
    if (credentialLookup) credentialLookups.set(provider, credentialLookup);
    const apiKey = (await credentialLookup)?.key;
    return {
      provider,
      model,
      ollamaThink: (v.OLLAMA_THINK ?? String(config.ollamaThink)) === 'true',
      apiKey,
      requestTimeoutMs: Number(v.AGENT_REQUEST_TIMEOUT_MS ?? config.agentTimeoutMs),
      maxOutputTokens,
      capabilities: registered?.capabilities as Record<string, unknown> | undefined,
      ...(role === LLM_ROLE.ANSWER
        ? {
            maxContextChars: Number(v.ANSWER_MAX_CONTEXT_CHARS ?? config.answerMaxContextChars),
            maxStreamDurationMs: Number(v.ANSWER_STREAM_MAX_DURATION_MS ?? config.answerStreamMaxDurationMs),
          }
        : {}),
      role,
    };
  };
  const [router, planner, answer] = await Promise.all([
    make(LLM_ROLE.ROUTER), make(LLM_ROLE.PLANNER), make(LLM_ROLE.ANSWER),
  ]);
  return { router, planner, answer };
}

export function modelForRole(runtime: RuntimeModelInput | undefined, role: LlmRole): RuntimeModelSnapshot {
  if (runtime && 'planner' in runtime) {
    const roleModel = { [LLM_ROLE.ROUTER]: runtime.router ?? runtime.planner, [LLM_ROLE.PLANNER]: runtime.planner, [LLM_ROLE.ANSWER]: runtime.answer };
    return roleModel[role];
  }
  return {
    ...(runtime ?? {
      provider: config.modelProvider,
      model: config.model,
      ollamaThink: config.ollamaThink,
      maxContextChars: config.answerMaxContextChars,
      maxStreamDurationMs: config.answerStreamMaxDurationMs,
    }),
    role,
  };
}

export function modelRequestTimeoutMs(runtime: RuntimeModelSnapshot): number {
  const configured = Number.isFinite(runtime.requestTimeoutMs)
    ? runtime.requestTimeoutMs!
    : config.agentTimeoutMs;
  return Math.max(1_000, configured);
}
