import { ServiceUnavailableException } from '@nestjs/common';
import { encryptCredential } from '../../llm-admin/provider-credentials.js';

export function encryptToolCredential(secret: string) {
  try {
    return encryptCredential(secret);
  } catch (error) {
    if (error instanceof Error &&
      ['LLM_CREDENTIALS_ENCRYPTION_KEY_REQUIRED', 'LLM_CREDENTIALS_ENCRYPTION_KEY_INVALID'].includes(error.message))
      throw new ServiceUnavailableException('CUSTOM_TOOL_ENCRYPTION_NOT_CONFIGURED');
    throw error;
  }
}
