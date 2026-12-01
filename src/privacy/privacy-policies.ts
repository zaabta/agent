import type { PrismaService } from '../prisma/prisma.service.js';
import { isIP } from 'node:net';
import { scan } from 'flare-redact';
import { PROVIDER_DESCRIPTORS } from '../llm-admin/provider-registry.js';
import {
  PRIVACY_ACTION,
  PRIVACY_ACTION_PRECEDENCE,
  PRIVACY_CLASSIFICATION,
  PRIVACY_ERRORS,
  PRIVACY_POLICY_SETTING_KEY,
  PRIVACY_POLICY_TENANT_SETTING_KEY,
  PRIVACY_PROVIDER_TRUST_CATEGORY,
} from './privacy.constants.js';
import { privacyPolicyConfigSchema } from './privacy.schema.js';
import type {
  PrivacyAction,
  PrivacyClassification,
  PrivacyPolicyConfig,
  PrivacyPolicyRule,
  PrivacyProviderTrust,
} from './privacy.types.js';
export { PRIVACY_ACTIONS, PRIVACY_CLASSIFICATIONS } from './privacy.constants.js';
export type {
  PrivacyAction,
  PrivacyClassification,
  PrivacyPolicyConfig,
  PrivacyPolicyRule,
  PrivacyProviderTrust,
} from './privacy.types.js';

export const EMPTY_PRIVACY_POLICY_CONFIG: PrivacyPolicyConfig = { rules: [], sensitiveTerms: [] };
export function parsePrivacyPolicyConfig(input: unknown): PrivacyPolicyConfig {
  const parsed = privacyPolicyConfigSchema.safeParse(input);
  if (!parsed.success) throw new Error(PRIVACY_ERRORS.POLICY_INVALID);
  const ids = new Set<string>();
  for (const rule of parsed.data.rules) {
    if (ids.has(rule.id)) throw new Error(PRIVACY_ERRORS.POLICY_DUPLICATE_ID);
    ids.add(rule.id);
  }
  return parsed.data;
}

const defaultAction: Record<PrivacyProviderTrust, Record<PrivacyClassification, PrivacyAction>> = {
  [PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL]: {
    [PRIVACY_CLASSIFICATION.PUBLIC]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.INTERNAL]: PRIVACY_ACTION.MASK,
    [PRIVACY_CLASSIFICATION.PERSONAL]: PRIVACY_ACTION.MASK,
    [PRIVACY_CLASSIFICATION.CONFIDENTIAL]: PRIVACY_ACTION.BLOCK,
    [PRIVACY_CLASSIFICATION.RESTRICTED]: PRIVACY_ACTION.BLOCK,
    [PRIVACY_CLASSIFICATION.AGGREGATE]: PRIVACY_ACTION.MASK,
    [PRIVACY_CLASSIFICATION.SECRET]: PRIVACY_ACTION.REDACT,
    [PRIVACY_CLASSIFICATION.UNKNOWN]: PRIVACY_ACTION.MASK,
  },
  [PRIVACY_PROVIDER_TRUST_CATEGORY.LOCAL]: {
    [PRIVACY_CLASSIFICATION.PUBLIC]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.INTERNAL]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.PERSONAL]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.CONFIDENTIAL]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.RESTRICTED]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.AGGREGATE]: PRIVACY_ACTION.ALLOW,
    [PRIVACY_CLASSIFICATION.SECRET]: PRIVACY_ACTION.REDACT,
    [PRIVACY_CLASSIFICATION.UNKNOWN]: PRIVACY_ACTION.ALLOW,
  },
};

const mandatoryAction: Record<PrivacyProviderTrust, Partial<Record<PrivacyClassification, PrivacyAction>>> = {
  [PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL]: {
    [PRIVACY_CLASSIFICATION.PERSONAL]: PRIVACY_ACTION.MASK,
    [PRIVACY_CLASSIFICATION.CONFIDENTIAL]: PRIVACY_ACTION.MASK,
    [PRIVACY_CLASSIFICATION.RESTRICTED]: PRIVACY_ACTION.BLOCK,
    [PRIVACY_CLASSIFICATION.SECRET]: PRIVACY_ACTION.REDACT,
    [PRIVACY_CLASSIFICATION.UNKNOWN]: PRIVACY_ACTION.MASK,
  },
  [PRIVACY_PROVIDER_TRUST_CATEGORY.LOCAL]: {
    [PRIVACY_CLASSIFICATION.SECRET]: PRIVACY_ACTION.REDACT,
  },
};

export function resolveProviderTrust(provider: string, effectiveEndpoint?: string): PrivacyProviderTrust {
  const descriptor = Object.hasOwn(PROVIDER_DESCRIPTORS, provider)
    ? PROVIDER_DESCRIPTORS[provider as keyof typeof PROVIDER_DESCRIPTORS]
    : undefined;
  if (descriptor?.category !== 'local' || !effectiveEndpoint) return PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  try {
    const endpoint = new URL(effectiveEndpoint);
    const hostname = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const addressFamily = isIP(hostname);
    const loopback = hostname === 'localhost' || hostname.endsWith('.localhost') ||
      (addressFamily === 4 && hostname.split('.').map(Number)[0] === 127) ||
      (addressFamily === 6 && hostname === '::1');
    const valid = ['http:', 'https:'].includes(endpoint.protocol) && Boolean(hostname) &&
      !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
    return valid && loopback
      ? PRIVACY_PROVIDER_TRUST_CATEGORY.LOCAL
      : PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  } catch {
    return PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  }
}

export function resolvePrivacyDecision(
  classification: PrivacyClassification,
  context: {
    source?: string;
    documentClassification?: PrivacyClassification;
    fieldPath?: string;
    providerTrust: PrivacyProviderTrust;
    tenantId?: string;
  },
  rules: PrivacyPolicyRule[],
  value?: string,
): { action: PrivacyAction; matchingTerms: string[]; fieldSpecific: boolean } {
  const matchesContext = (rule: PrivacyPolicyRule) =>
    rule.enabled &&
    (!rule.classification || rule.classification === classification) &&
    (!rule.source || rule.source === context.source) &&
    (!rule.documentClassification || rule.documentClassification === context.documentClassification) &&
    (!rule.fieldPath || rule.fieldPath === context.fieldPath) &&
    (!rule.providerTrust || rule.providerTrust === context.providerTrust) &&
    (!rule.tenantId || rule.tenantId === context.tenantId);
  const matches = rules.filter((rule) => matchesContext(rule) && !rule.terms?.length);
  const termRules =
    value === undefined
      ? []
      : rules.filter(
          (rule) =>
            matchesContext(rule) &&
            Boolean(rule.terms?.length && scan(value, { only: ['custom_term'], terms: rule.terms }).length),
        );
  const stricter = (current: PrivacyAction, next: PrivacyAction) =>
    PRIVACY_ACTION_PRECEDENCE[next] > PRIVACY_ACTION_PRECEDENCE[current] ? next : current;
  let action = matches.length
    ? matches.map((rule) => rule.action).reduce(stricter)
    : defaultAction[context.providerTrust][classification];
  action = termRules.map((rule) => rule.action).reduce(stricter, action);
  const aggregateApproval = matches.some(
    (rule) =>
      rule.action === PRIVACY_ACTION.ALLOW &&
      rule.classification === PRIVACY_CLASSIFICATION.AGGREGATE &&
      Boolean(rule.fieldPath),
  );
  if (
    context.providerTrust === PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL &&
    classification === PRIVACY_CLASSIFICATION.AGGREGATE &&
    action === PRIVACY_ACTION.ALLOW &&
    !aggregateApproval
  )
    action = PRIVACY_ACTION.MASK;
  const unknownDocumentEvidence =
    context.source === 'document' && context.documentClassification === PRIVACY_CLASSIFICATION.UNKNOWN;
  const minimum = unknownDocumentEvidence && context.providerTrust === PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL
    ? PRIVACY_ACTION.BLOCK
    : mandatoryAction[context.providerTrust][classification];
  if (minimum && PRIVACY_ACTION_PRECEDENCE[action] < PRIVACY_ACTION_PRECEDENCE[minimum]) action = minimum;
  return {
    action,
    matchingTerms: termRules.flatMap((rule) => rule.terms ?? []),
    fieldSpecific: [...matches, ...termRules].some((rule) => Boolean(rule.fieldPath)),
  };
}

export function effectivePrivacyAction(
  classification: PrivacyClassification,
  context: {
    source?: string;
    documentClassification?: PrivacyClassification;
    fieldPath?: string;
    providerTrust: PrivacyProviderTrust;
    tenantId?: string;
  },
  rules: PrivacyPolicyRule[],
): PrivacyAction {
  return resolvePrivacyDecision(classification, context, rules).action;
}

const CACHE_MS = 1500;
const cache = new Map<string, { expiresAt: number; value: PrivacyPolicyConfig }>();
export function invalidatePrivacyPolicyCache(tenantId?: string) {
  if (tenantId) cache.delete(PRIVACY_POLICY_TENANT_SETTING_KEY(tenantId));
  else cache.clear();
}
export async function loadPrivacyPolicyConfig(
  prisma: PrismaService,
  tenantId?: string,
): Promise<PrivacyPolicyConfig> {
  const tenantKey = tenantId ? PRIVACY_POLICY_TENANT_SETTING_KEY(tenantId) : undefined;
  const cacheKey = tenantKey ?? PRIVACY_POLICY_SETTING_KEY;
  const existing = cache.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) return existing.value;
  try {
    const row = tenantKey ? await prisma.runtimeSetting.findUnique({ where: { key: tenantKey } }) : null;
    const stored =
      row ?? (await prisma.runtimeSetting.findUnique({ where: { key: PRIVACY_POLICY_SETTING_KEY } }));
    const value = stored ? parsePrivacyPolicyConfig(JSON.parse(stored.value)) : EMPTY_PRIVACY_POLICY_CONFIG;
    cache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  } catch {
    throw new Error(PRIVACY_ERRORS.POLICY_UNAVAILABLE);
  }
}
