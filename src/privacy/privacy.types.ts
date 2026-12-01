import type {
  PRIVACY_ACTION,
  PRIVACY_CLASSIFICATION,
  PRIVACY_PROVIDER_TRUST_CATEGORY,
} from './privacy.constants.js';

export type PrivacyClassification = (typeof PRIVACY_CLASSIFICATION)[keyof typeof PRIVACY_CLASSIFICATION];
export type PrivacyAction = (typeof PRIVACY_ACTION)[keyof typeof PRIVACY_ACTION];
export type PrivacyProviderTrust =
  (typeof PRIVACY_PROVIDER_TRUST_CATEGORY)[keyof typeof PRIVACY_PROVIDER_TRUST_CATEGORY];
export type PrivacyPolicyRule = {
  id: string;
  name: string;
  enabled: boolean;
  action: PrivacyAction;
  classification?: PrivacyClassification;
  source?: string;
  documentClassification?: PrivacyClassification;
  fieldPath?: string;
  providerTrust?: PrivacyProviderTrust;
  tenantId?: string;
  terms?: string[];
};
export type PrivacyPolicyConfig = { rules: PrivacyPolicyRule[]; sensitiveTerms: string[] };
