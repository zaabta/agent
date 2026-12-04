import { z } from 'zod';
import {
  PRIVACY_ACTION,
  PRIVACY_CLASSIFICATION,
  PRIVACY_PROVIDER_TRUST_CATEGORY,
  PRIVACY_DISCLOSURE_PURPOSES,
} from './privacy.constants.js';
import { CLOUD_PROVIDERS } from '../llm-admin/provider-registry.js';

const classificationSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.toLowerCase() === 'context' ? 'INTERNAL' : value),
  z.enum(PRIVACY_CLASSIFICATION).optional(),
);

export const privacyPolicyRuleSchema = z
  .object({
    id: z.string().min(1).max(80),
    name: z.string().min(1).max(120),
    enabled: z.boolean(),
    action: z.enum(PRIVACY_ACTION),
    classification: classificationSchema,
    source: z.string().min(1).max(80).optional(),
    sourceId: z.string().min(1).max(200).optional(),
    provider: z.string().max(80).refine((value) => (CLOUD_PROVIDERS as readonly string[]).includes(value)).optional(),
    purpose: z.enum(PRIVACY_DISCLOSURE_PURPOSES).optional(),
    documentClassification: classificationSchema,
    fieldPath: z.string().min(1).max(300).optional(),
    providerTrust: z.enum(PRIVACY_PROVIDER_TRUST_CATEGORY).optional(),
    tenantId: z.string().min(1).max(120).optional(),
    terms: z.array(z.string().min(1).max(200)).max(50).optional(),
  })
  .strict();

export const privacyPolicyConfigSchema = z
  .object({
    rules: z.array(privacyPolicyRuleSchema).max(100).default([]),
    sensitiveTerms: z.array(z.string().min(1).max(200)).max(1000).default([]),
  })
  .strict();
