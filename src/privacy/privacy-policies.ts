import type { PrismaService } from '../prisma/prisma.service.js';
import { isIP } from 'node:net';
import { scan } from 'flare-redact';
import { PROVIDER_DESCRIPTORS } from '../llm-admin/provider-registry.js';
import { config } from '../config.js';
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

export function normalizeProviderEndpoint(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash)
      return undefined;
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
    return url.origin.toLowerCase() + url.pathname;
  } catch {
    return undefined;
  }
}

export function resolveProviderTrust(provider: string, effectiveEndpoint?: string): PrivacyProviderTrust {
  const descriptor = Object.hasOwn(PROVIDER_DESCRIPTORS, provider)
    ? PROVIDER_DESCRIPTORS[provider as keyof typeof PROVIDER_DESCRIPTORS]
    : undefined;
  if (descriptor?.category !== 'local' || !effectiveEndpoint) return PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  try {
    const endpoint = new URL(effectiveEndpoint);
    const hostname = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const normalizedEndpoint = normalizeProviderEndpoint(effectiveEndpoint);
    if (!normalizedEndpoint) return PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
    const addressFamily = isIP(hostname);
    const loopback =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      (addressFamily === 4 && hostname.split('.').map(Number)[0] === 127) ||
      (addressFamily === 6 && hostname === '::1');
    const internalHost = (() => {
      if (loopback) return true;
      if (addressFamily === 4) {
        const octets = hostname.split('.').map(Number);
        return octets[0] === 10 ||
          (octets[0] === 192 && octets[1] === 168) ||
          (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
          (octets[0] === 169 && octets[1] === 254) ||
          (octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127);
      }
      if (addressFamily === 6) return /^(?:fc|fd|fe[89ab])/i.test(hostname);
      return !hostname.includes('.') || /\.(?:local|internal|svc|cluster\.local)$/i.test(hostname);
    })();
    const approved = config.approvedLocalModelEndpoints.some((value) => normalizeProviderEndpoint(value) === normalizedEndpoint);
    return internalHost && approved
      ? PRIVACY_PROVIDER_TRUST_CATEGORY.LOCAL
      : PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  } catch {
    return PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL;
  }
}

export function requireTrustedProviderEndpoint(provider: string, endpoint: string): void {
  if (resolveProviderTrust(provider, endpoint) !== PRIVACY_PROVIDER_TRUST_CATEGORY.LOCAL)
    throw new Error('PROVIDER_ENDPOINT_NOT_APPROVED');
}

export function resolvePrivacyDecision(
  classification: PrivacyClassification,
  context: {
    source?: string;
    sourceId?: string;
    provider?: string;
    purpose?: string;
    documentClassification?: PrivacyClassification;
    fieldPath?: string;
    providerTrust: PrivacyProviderTrust;
    tenantId?: string;
    protectionOnly?: boolean;
  },
  rules: PrivacyPolicyRule[],
  value?: string,
): { action: PrivacyAction; matchingTerms: string[]; fieldSpecific: boolean } {
  const matchesContext = (rule: PrivacyPolicyRule) =>
    rule.enabled &&
    (!rule.classification || rule.classification === classification) &&
    (!rule.source || rule.source === context.source) &&
    (!rule.sourceId || rule.sourceId === context.sourceId) &&
    (!rule.provider || rule.provider === context.provider) &&
    (!rule.purpose || rule.purpose === context.purpose) &&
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
  const explicitlyApprovedUnknownDocument = matches.some((rule) =>
    rule.action === PRIVACY_ACTION.ALLOW &&
    rule.classification === PRIVACY_CLASSIFICATION.UNKNOWN &&
    rule.source === 'document' &&
    Boolean(rule.sourceId && rule.provider && rule.purpose) &&
    rule.documentClassification === PRIVACY_CLASSIFICATION.UNKNOWN &&
    rule.providerTrust === PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL,
  );
  const minimum = unknownDocumentEvidence && context.providerTrust === PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL &&
    !context.protectionOnly && !explicitlyApprovedUnknownDocument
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
