import { randomUUID } from 'node:crypto';
import { createVault, redact, restore, scan, type Vault } from 'flare-redact';
import { modelEndpoint, type RuntimeModelSnapshot } from '../llm-admin/runtime-model.js';
import {
  PRIVACY_ACTION,
  PRIVACY_CLASSIFICATION,
  PRIVACY_CLASSIFICATIONS,
  PRIVACY_ERRORS,
  PRIVACY_PROVIDER_TRUST_CATEGORY,
} from './privacy.constants.js';
import {
  EMPTY_PRIVACY_POLICY_CONFIG,
  resolvePrivacyDecision,
  resolveProviderTrust,
} from './privacy-policies.js';
import type { PrivacyClassification, PrivacyPolicyConfig, PrivacyProviderTrust } from './privacy.types.js';

type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  additionalProperties?: Schema | boolean;
  ['x-sitepilot-security']?: string;
  ['x-sensitivity']?: string;
};
type ModelRunnable<T> = { invoke(input: unknown, options?: unknown): Promise<T> };

export function createPrivacyGateway(
  policyConfig: PrivacyPolicyConfig = EMPTY_PRIVACY_POLICY_CONFIG,
  tenantId?: string,
) {
  const vaults = new Map<string, Set<Vault>>();
  let vaultState = new WeakMap<Vault, {
    mappings: Map<string, string>;
    references: Map<string, string>;
    scannedEntries: number;
  }>();
  const referencesByValue = new Map<string, string>();
  const protocolValues = new Set<string>();
  const numericPlaceholders = new Set<string>();
  let maskTextVault: Vault | undefined;
  let allowlistCache: string[] | undefined;
  const metrics = {
    requestId: undefined as string | undefined,
    executionStage: 'initialization',
    providerTrust: PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL as PrivacyProviderTrust,
    classifications: {} as Record<string, number>,
    maskedValueCount: 0,
    restoredValueCount: 0,
    redactedValueCount: 0,
    blockedRequestCount: 0,
    policyDecision: PRIVACY_ACTION.MASK as string,
    evidenceCounts: { total: 0, documents: 0, registeredTools: 0, structured: 0 },
  };
  const blockRequest = (): never => {
    metrics.blockedRequestCount++;
    throw new Error(PRIVACY_ERRORS.REQUEST_BLOCKED);
  };
  const safelyRedact = <T>(value: T, vault: Vault): T => {
    try {
      return vault.redact(value);
    } catch {
      throw new Error('PRIVACY_MASKING_FAILED');
    }
  };
  const startedAt = performance.now();
  let destination: RuntimeModelSnapshot | undefined;
  const addVault = (purpose: string, vault: Vault) => {
    if (!vault.size) return new Map<string, string>();
    const purposes = vaults.get(purpose) ?? new Set<Vault>();
    purposes.add(vault);
    vaults.set(purpose, purposes);
    const state = vaultState.get(vault) ?? {
      mappings: new Map<string, string>(),
      references: new Map<string, string>(),
      scannedEntries: 0,
    };
    const entries = vault.entries().slice(state.scannedEntries);
    if (!entries.length) {
      vaultState.set(vault, state);
      return new Map(state.references);
    }
    const secrets = new Set(
      scan(
        entries.map(([, original]) => original),
        { preset: 'llm', enable: ['high_entropy'], includeValues: true },
      )
        .filter((finding) => finding.risk === 'critical')
        .map((finding) => finding.value)
        .filter((value): value is string => Boolean(value)),
    );
    let retainedEntries = 0;
    for (const [placeholder, original] of entries) {
      if (!secrets.has(original)) {
        state.mappings.set(placeholder, original);
        const type = numericPlaceholders.has(placeholder)
          ? 'NUMBER'
          : /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/.test(original)
            ? 'DATE'
            : 'STRING';
        const key = `${type}:${original}`;
        let reference = referencesByValue.get(key);
        if (!reference) {
          reference = `⟦VALUE:${type}:${randomUUID()}⟧`;
          referencesByValue.set(key, reference);
        }
        state.references.set(placeholder, reference);
        state.mappings.set(reference, original);
        if (type === 'NUMBER') numericPlaceholders.add(reference);
        retainedEntries++;
      }
    }
    state.scannedEntries += entries.length;
    vaultState.set(vault, state);
    allowlistCache = undefined;
    metrics.maskedValueCount += retainedEntries;
    return new Map(state.references);
  };
  const normalizeReferences = (value: unknown, references: Map<string, string>): unknown => {
    if (typeof value === 'string') {
      let normalized = value;
      for (const [placeholder, reference] of references)
        normalized = normalized.replaceAll(placeholder, reference);
      return normalized;
    }
    if (Array.isArray(value)) return value.map((item) => normalizeReferences(item, references));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [
        normalizeReferences(key, references) as string,
        normalizeReferences(item, references),
      ]));
    return value;
  };
  const restoreFrom = (value: unknown, purposes: string[]) => {
    const sourceText = JSON.stringify(value);
    const mappings = new Map(
      purposes.flatMap((purpose) =>
        [...(vaults.get(purpose) ?? [])].flatMap((vault) => [...(vaultState.get(vault)?.mappings ?? [])]),
      ),
    );
    const restored = restore(value, mappings);
    const restoredText = JSON.stringify(restored);
    if (restoredText && /⟦VALUE:(?:STRING|NUMBER|DATE):[0-9a-f-]{36}⟧/i.test(restoredText))
      throw new Error('INVALID_PRIVACY_REFERENCE');
    if (sourceText !== restoredText) metrics.restoredValueCount++;
    return restored;
  };
  const allowlist = () => allowlistCache ??= [
    ...new Set([
      ...protocolValues,
      ...[...vaults.values()].flatMap((purposes) =>
        [...purposes].flatMap((vault) => [...(vaultState.get(vault)?.references.values() ?? [])]),
      ),
    ]),
  ];
  const policyTerms = policyConfig.rules
    .filter((rule) => rule.enabled && rule.action === PRIVACY_ACTION.MASK)
    .flatMap((rule) => rule.terms ?? []);
  const terms = [...new Set([...policyConfig.sensitiveTerms, ...policyTerms])];
  const trust = (): PrivacyProviderTrust =>
    destination
      ? resolveProviderTrust(destination.provider, modelEndpoint(destination.provider))
      : 'EXTERNAL';
  const classification = (value?: string): PrivacyClassification => {
    const normalized = value?.toUpperCase();
    if (normalized === 'CONTEXT') return PRIVACY_CLASSIFICATION.INTERNAL;
    return normalized && (PRIVACY_CLASSIFICATIONS as readonly string[]).includes(normalized)
      ? (normalized as PrivacyClassification)
      : 'UNKNOWN';
  };
  const maskText = (
    value: string,
    context: {
      classification?: string;
      source?: string;
      fieldPath?: string;
      documentClassification?: string;
      exact?: boolean;
      unstructured?: boolean;
    } = {},
  ) => {
    const trustCategory = trust();
    metrics.providerTrust = trustCategory;
    const classified = classification(context.classification ?? context.documentClassification);
    metrics.classifications[classified] = (metrics.classifications[classified] ?? 0) + 1;
    const decision = resolvePrivacyDecision(
      classified,
      {
        source: context.source,
        ...(context.documentClassification !== undefined
          ? { documentClassification: classification(context.documentClassification) }
          : {}),
        fieldPath: context.fieldPath,
        providerTrust: trustCategory,
        tenantId,
      },
      policyConfig.rules,
      value,
    );
    const effectiveAction = decision.action;
    metrics.policyDecision = effectiveAction;
    if (effectiveAction === PRIVACY_ACTION.BLOCK) {
      blockRequest();
    }
    if (effectiveAction === PRIVACY_ACTION.ALLOW) return value;
    if (effectiveAction === PRIVACY_ACTION.REDACT) {
      metrics.redactedValueCount++;
      const matches = decision.matchingTerms;
      return matches.length ? redact(value, { terms: matches, mask: '[REDACTED]' }) : '[REDACTED]';
    }
    if (
      context.unstructured &&
      context.source === 'document' &&
      trustCategory === PRIVACY_PROVIDER_TRUST_CATEGORY.EXTERNAL &&
      scan(value, {
        only: ['custom_term'],
        terms: [...policyConfig.sensitiveTerms, ...decision.matchingTerms],
      }).some((finding) => finding.start === 0 && finding.end === value.length)
    ) {
      blockRequest();
    }
    if (context.exact || decision.matchingTerms.length) {
      const vault = createVault({
        preset: 'llm',
        enable: ['high_entropy'],
        allow: allowlist(),
        terms: [...terms, ...decision.matchingTerms, ...(context.exact ? [value] : [])],
      });
      const masked = safelyRedact(value, vault);
      return normalizeReferences(masked, addVault('evidence', vault)) as string;
    }
    maskTextVault ??= createVault({
      preset: 'llm',
      enable: ['high_entropy'],
      redactKeys: true,
      allow: allowlist(),
      terms,
    });
    const masked = safelyRedact(value, maskTextVault);
    return normalizeReferences(masked, addVault('prompt', maskTextVault)) as string;
  };
  return {
    setRequestId(requestId: string) {
      metrics.requestId = requestId;
    },
    setExecutionStage(stage: string) {
      metrics.executionStage = stage.slice(0, 80);
    },
    recordEvidenceCounts(counts: { total: number; documents: number; registeredTools: number; structured: number }) {
      metrics.evidenceCounts = { ...counts };
    },
    allowValues(values: string[]) {
      values.filter(Boolean).forEach((value) => protocolValues.add(value));
      allowlistCache = undefined;
      maskTextVault = undefined;
    },
    setDestination(snapshot: RuntimeModelSnapshot) {
      destination = snapshot;
      metrics.providerTrust = resolveProviderTrust(snapshot.provider, modelEndpoint(snapshot.provider));
    },
    mask: (
      value: string,
      context: {
        classification?: string;
        source?: string;
        fieldPath?: string;
        documentClassification?: string;
        unstructured?: boolean;
      } = {},
    ) =>
      maskText(value, {
        ...context,
        exact:
          !context.unstructured &&
          classification(context.classification ?? context.documentClassification) !==
            PRIVACY_CLASSIFICATION.UNKNOWN,
      }),
    protectEvidence(
      value: unknown,
      schema: unknown,
      context: { source?: string; documentClassification?: string; classification?: string } = {},
    ): string {
      const exactValues: string[] = [];
      const numericValues = new Set<string>();
      const visit = (
        item: unknown,
        contract?: Schema,
        inherited?: PrivacyClassification,
        path = '',
        inheritedExplicit = false,
      ): unknown => {
        const ownClassification = contract?.['x-sitepilot-security'] ?? contract?.['x-sensitivity'];
        const classified = ownClassification
          ? classification(ownClassification)
          : (inherited ?? classification(context.classification ?? context.documentClassification));
        const explicitlyClassified = ownClassification !== undefined || inheritedExplicit;
        const fieldContext = {
          source: context.source ?? 'structured',
          ...(context.documentClassification !== undefined
            ? { documentClassification: classification(context.documentClassification) }
            : {}),
          fieldPath: path,
          providerTrust: trust(),
          tenantId,
        };
        const decision = resolvePrivacyDecision(
          classified,
          fieldContext,
          policyConfig.rules,
          typeof item === 'string' ? item : undefined,
        );
        const action = decision.action;
        metrics.providerTrust = fieldContext.providerTrust;
        metrics.classifications[classified] = (metrics.classifications[classified] ?? 0) + 1;
        metrics.policyDecision = action;
        if (action === PRIVACY_ACTION.BLOCK) {
          blockRequest();
        }
        if (classified === PRIVACY_CLASSIFICATION.SECRET || action === PRIVACY_ACTION.REDACT) {
          metrics.redactedValueCount++;
          return '[REDACTED_SECRET]';
        }
        if (action === PRIVACY_ACTION.ALLOW) {
          if (typeof item !== 'object' || item === null) return item;
        }
        if (action === PRIVACY_ACTION.MASK && (typeof item === 'string' || typeof item === 'number')) {
          if (explicitlyClassified || decision.fieldSpecific || typeof item === 'number') {
            exactValues.push(String(item));
            if (typeof item === 'number') numericValues.add(String(item));
            return String(item);
          }
          return maskText(String(item), {
            classification: classified,
            source: context.source ?? 'structured',
            fieldPath: path,
            documentClassification: context.documentClassification,
          });
        }
        if (Array.isArray(item))
          return item.map((child, index) =>
            visit(child, contract?.items, classified, `${path}[${index}]`, explicitlyClassified),
          );
        if (item && typeof item === 'object') {
          const props = contract?.properties ?? {};
          return Object.fromEntries(
            Object.entries(item).map(([key, child]) => [
              key,
              visit(
                child,
                props[key] ??
                  (typeof contract?.additionalProperties === 'object'
                    ? contract.additionalProperties
                    : undefined),
                classified,
                path ? `${path}.${key}` : key,
                explicitlyClassified,
              ),
            ]),
          );
        }
        return item;
      };
      const prepared = visit(value, schema as Schema);
      if (exactValues.length) {
        const vault = createVault({
          preset: 'llm',
          enable: ['high_entropy'],
          redactKeys: false,
          allow: allowlist(),
          terms: [...terms, ...exactValues],
        });
        const masked = safelyRedact(prepared, vault);
        const entriesByPlaceholder = new Map(vault.entries());
        const placeholders = new Set(entriesByPlaceholder.keys());
        const collectNumericPlaceholders = (item: unknown, contract?: Schema) => {
          const type = contract?.type;
          const numeric = type === 'number' || type === 'integer' ||
            (Array.isArray(type) && type.some((entry) => entry === 'number' || entry === 'integer'));
          if (numeric && typeof item === 'string' && placeholders.has(item) &&
              numericValues.has(entriesByPlaceholder.get(item) ?? ''))
            numericPlaceholders.add(item);
          if (Array.isArray(item)) {
            for (const child of item) collectNumericPlaceholders(child, contract?.items);
          } else if (item && typeof item === 'object') {
            const props = contract?.properties ?? {};
            for (const [key, child] of Object.entries(item))
              collectNumericPlaceholders(child, props[key] ?? (typeof contract?.additionalProperties === 'object' ? contract.additionalProperties : undefined));
          }
        };
        collectNumericPlaceholders(masked, schema as Schema);
        const normalized = normalizeReferences(masked, addVault('evidence', vault));
        return JSON.stringify(normalized);
      }
      return JSON.stringify(prepared);
    },
    async invoke<T>(
      model: ModelRunnable<T>,
      input: unknown,
      options: unknown,
      purpose: string,
      snapshot: RuntimeModelSnapshot,
    ): Promise<T> {
      const providerTrust = resolveProviderTrust(snapshot.provider, modelEndpoint(snapshot.provider));
      metrics.providerTrust = providerTrust;
      const decision = resolvePrivacyDecision(
        PRIVACY_CLASSIFICATION.INTERNAL,
        {
          source: 'prompt',
          providerTrust,
          tenantId,
        },
        policyConfig.rules,
      );
      metrics.classifications[PRIVACY_CLASSIFICATION.INTERNAL] =
        (metrics.classifications[PRIVACY_CLASSIFICATION.INTERNAL] ?? 0) + 1;
      metrics.policyDecision = decision.action;
      if (decision.action === PRIVACY_ACTION.BLOCK) {
        blockRequest();
      }
      const invocationTerms = new Set(terms);
      const prepare = (value: unknown): unknown => {
        if (typeof value === 'string') {
          const textDecision = resolvePrivacyDecision(
            PRIVACY_CLASSIFICATION.INTERNAL,
            {
              source: 'prompt',
              providerTrust,
              tenantId,
            },
            policyConfig.rules,
            value,
          );
          if (textDecision.action === PRIVACY_ACTION.BLOCK) {
            blockRequest();
          }
          if (textDecision.action === PRIVACY_ACTION.REDACT && textDecision.matchingTerms.length) {
            metrics.redactedValueCount++;
            return redact(value, { terms: textDecision.matchingTerms, mask: '[REDACTED]' });
          }
          textDecision.matchingTerms.forEach((term) => invocationTerms.add(term));
          return value;
        }
        if (Array.isArray(value)) return value.map(prepare);
        if (value && typeof value === 'object')
          return Object.assign(
            Object.create(Object.getPrototypeOf(value)),
            ...Object.entries(value).map(([key, item]) => ({ [key]: prepare(item) })),
          );
        return value;
      };
      const vault = createVault({
        preset: 'llm',
        enable: ['high_entropy'],
        redactKeys: true,
        allow: allowlist(),
        terms: [...invocationTerms],
      });
      const safe = safelyRedact(prepare(input), vault);
      const normalized = normalizeReferences(safe, addVault(purpose, vault));
      return model.invoke(normalized, options);
    },
    restoreForTool(value: unknown, schema?: unknown): unknown {
      const mappings = new Map(
        ['planner', 'evidence', 'prompt'].flatMap((purpose) =>
          [...(vaults.get(purpose) ?? [])].flatMap((vault) => [...(vaultState.get(vault)?.mappings ?? [])]),
        ),
      );
      const restoreTypes = (item: unknown, contract?: Schema): unknown => {
        const type = contract?.type;
        const numeric = type === 'number' || type === 'integer' ||
          (Array.isArray(type) && type.some((entry) => entry === 'number' || entry === 'integer'));
        if (numeric && typeof item === 'string' && numericPlaceholders.has(item)) {
          const original = mappings.get(item);
          if (original !== undefined && Number.isFinite(Number(original))) return Number(original);
        }
        if (Array.isArray(item)) return item.map((child) => restoreTypes(child, contract?.items));
        if (item && typeof item === 'object') {
          const props = contract?.properties ?? {};
          return Object.fromEntries(Object.entries(item).map(([key, child]) => [
            key,
            restoreTypes(child, props[key] ?? (typeof contract?.additionalProperties === 'object' ? contract.additionalProperties : undefined)),
          ]));
        }
        return item;
      };
      return restoreFrom(restoreTypes(value, schema as Schema), ['planner', 'evidence', 'prompt']);
    },
    restoreForAnswer<T>(value: T): T {
      return restoreFrom(value, ['answer', 'clarification', 'planner', 'router', 'evidence', 'prompt']) as T;
    },
    snapshotMetrics() {
      return {
        ...metrics,
        classifications: { ...metrics.classifications },
        durationMs: Math.round(performance.now() - startedAt),
      };
    },
    reset() {
      vaults.clear();
      protocolValues.clear();
      numericPlaceholders.clear();
      referencesByValue.clear();
      vaultState = new WeakMap();
      maskTextVault = undefined;
      allowlistCache = undefined;
    },
  };
}

export type PrivacyGateway = ReturnType<typeof createPrivacyGateway>;
