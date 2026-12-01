import { api, type PrivacyDocumentClassification } from '../../lib/api/client';

export async function loadPrivacyDocuments(tenantId?: string, signal?: AbortSignal) {
  const first = await api.privacyDocumentClassifications(1, 500, tenantId, signal);
  const pages = Math.ceil(first.total / first.limit);
  const rest: PrivacyDocumentClassification[][] = [];
  for (let page = 2; page <= pages; page += 1) {
    const result = await api.privacyDocumentClassifications(page, first.limit, tenantId, signal);
    rest.push(result.documents);
  }
  return [...first.documents, ...rest.flat()];
}

export function safeEndpoint(endpoint?: string) {
  if (!endpoint) return '';
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}
