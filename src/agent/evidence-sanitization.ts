type JsonSchema = {
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
  ['x-sitepilot-security']?: 'aggregate' | 'context' | 'personal' | 'secret';
};

/** Preserve only explicitly classified aggregate numbers; redact unknown numeric values by default. */
export function maskEvidenceForModel(
  value: unknown,
  schema: unknown,
  privacy: { mask: (value: string) => string },
): string {
  const replacements = new Map<string, string>();
  let next = 0;
  const visit = (item: unknown, contract?: JsonSchema, inherited?: JsonSchema['x-sitepilot-security']): unknown => {
    const classification = contract?.['x-sitepilot-security'] ?? inherited;
    if (classification === 'secret' || classification === 'personal') return '[REDACTED]';
    if ((classification === 'aggregate' || classification === 'context') && typeof item === 'number' && Number.isFinite(item)) {
      const token = `__SITEPILOT_AGGREGATE_${next++}__`;
      replacements.set(token, String(item));
      return token;
    }
    if (Array.isArray(item)) return item.map((child) => visit(child, contract?.items, classification));
    if (item && typeof item === 'object') {
      const properties = contract?.properties ?? {};
      return Object.fromEntries(
        Object.entries(item).map(([key, child]) => [
          key,
          visit(child, properties[key] ?? (typeof contract?.additionalProperties === 'object' ? contract.additionalProperties : undefined), classification),
        ]),
      );
    }
    if (typeof item === 'number') return '[UNCLASSIFIED_NUMBER]';
    if (typeof item === 'string') return privacy.mask(item);
    return item;
  };
  let serialized = privacy.mask(JSON.stringify(visit(value, schema as JsonSchema)));
  for (const [token, number] of replacements) serialized = serialized.replaceAll(`"${token}"`, number);
  return serialized;
}
