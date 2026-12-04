import { z } from "zod";
import { APP_DOCUMENT_STATUS_VALUES, APP_DOCUMENT_VERSION_STATUS_VALUES } from "../../features/documents/documents.constants";

export const tenantRoleSchema = z.enum([
  "SUPER_ADMIN",
  "TENANT_ADMIN",
  "MEMBER",
  "READ_ONLY",
]);
export const healthResponseSchema = z.object({
  ok: z.boolean(),
  service: z.string(),
  prototype: z.boolean(),
  database: z.string(),
  retrieval: z.string(),
});
export const assignableTenantRoleSchema = z.enum([
  "TENANT_ADMIN",
  "MEMBER",
  "READ_ONLY",
]);
export const tenantMemberSchema = z.object({
  role: tenantRoleSchema,
  createdAt: z.string(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    emailDisplay: z.string().nullable().optional(),
    displayName: z.string().nullable(),
    disabledAt: z.string().nullable(),
  }),
});
export const addTenantMemberResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    emailDisplay: z.string().nullable().optional(),
    displayName: z.string().nullable(),
  }),
  tenantId: z.string(),
  role: assignableTenantRoleSchema,
});
export const changeTenantMemberRoleResponseSchema = z.object({
  userId: z.string(),
  tenantId: z.string(),
  role: assignableTenantRoleSchema,
});
export const authResponseSchema = z.object({
  accessToken: z.string(),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().positive(),
  user: z.object({
    id: z.string(),
    username: z.string().optional(),
    displayName: z.string().nullable().optional(),
  }),
});
const currentAccountSchema = z.object({
  id: z.string(),
  email: z.string().nullable().optional(),
  emailDisplay: z.string().nullable().optional(),
  username: z.string().optional(),
  displayName: z.string().nullable().optional(),
});
export const authMeResponseSchema = z
  .object({ ...currentAccountSchema.shape, role: tenantRoleSchema.nullable() })
  .transform(({ role, ...user }) => ({ user, role }));
export const customToolParameterSchema = z.object({
  name: z.string(),
  type: z.enum(["string", "number", "integer", "boolean"]),
  required: z.boolean(),
  description: z.string().optional(),
  queryParameter: z.string(),
});
const customToolParameterPayloadSchema = z.object({
  name: z.string(),
  type: z.enum(["string", "number", "integer", "boolean"]),
  required: z.boolean().optional(),
  description: z.string().optional(),
  queryParameter: z.string().optional(),
});
export const customToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  displayName: z.string(),
  description: z.string(),
  type: z.literal("HTTP_GET"),
  endpoint: z.string().nullable(),
  authHeaderName: z.enum(["Authorization", "X-API-Key"]).nullable().optional(),
  authPrefix: z.string().nullable().optional(),
  parameters: z.array(customToolParameterSchema),
  connectionProfile: z.string().optional(),
  authScope: z.enum(["NONE", "SHARED", "PER_USER"]).default("NONE"),
  connectionCredentialId: z.string().nullable().optional(),
  allowedUserIds: z.array(z.string()).optional(),
  path: z.string().optional(),
  queryMappings: z.record(z.string(), z.string()),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()),
  authSecretRef: z.string().nullable().optional(),
  authSecretConfigured: z.boolean(),
  enabled: z.boolean(),
  effectClassification: z.literal("READ_ONLY"),
  timeoutMs: z.number(),
  maxResponseBytes: z.number(),
  configurationVersion: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  createdBy: z.string(),
  updatedBy: z.string(),
});
export const customToolPayloadSchema = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  description: z.string(),
  endpoint: z.string().optional(),
  connectionProfile: z.string().optional(),
  path: z.string().optional(),
  authScope: z.enum(["NONE", "SHARED", "PER_USER"]).optional(),
  connectionCredentialId: z.string().nullable().optional(),
  allowedUserIds: z.array(z.string()).optional(),
  auth: z.object({
    headerName: z.enum(["Authorization", "X-API-Key"]),
    prefix: z.string().optional(),
    secret: z.string().optional(),
  }).nullable().optional(),
  parameters: z.array(customToolParameterPayloadSchema).optional(),
  queryMappings: z.record(z.string(), z.string()).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().optional(),
  maxResponseBytes: z.number().optional(),
});
export const customToolConnectionSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  baseUrl: z.string(),
  allowLocalHttp: z.boolean(),
  privateNetworkAccess: z.boolean().default(false),
  privateDestinationAddresses: z.array(z.string()).default([]),
  destinationApproval: z.object({
    id: z.string(), hostname: z.string(), port: z.number(), addresses: z.array(z.string()),
    status: z.enum(["PENDING", "APPROVED", "REJECTED", "REVOKED", "SUPERSEDED"]),
    requestedBy: z.string(), requestedAt: z.string(), approvedBy: z.string().nullable(), approvedAt: z.string().nullable(),
    reviewedBy: z.string().nullable(), reviewedAt: z.string().nullable(), revokedBy: z.string().nullable(), revokedAt: z.string().nullable(), expiresAt: z.string().nullable(),
  }).nullable().default(null),
  tokenUrl: z.string().nullable(),
  clientId: z.string().nullable(),
  host: z.string(),
  trustedInternal: z.boolean(),
  authStrategy: z.enum(["NONE", "SHARED", "ATOMIC_COOKIE_REFRESH", "OAUTH2_REFRESH"]),
  enabled: z.boolean(),
  authenticationCapabilities: z.object({
    atomicPerUserLogin: z.boolean(),
    oauth2Refresh: z.boolean(),
  }),
  mcpServerUrl: z.string().optional(),
  mcpTransport: z.enum(["STREAMABLE_HTTP"]).optional(),
  mcpAuthMode: z.enum(["NONE", "PER_USER"]).optional(),
  mcpAllowedTools: z.array(z.string()).optional(),
  mcpDiscoveredTools: z.array(z.object({
    name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()),
  })).optional(),
  mcpConnectionStatus: z.enum(["CONNECTED", "DISCONNECTED", "ERROR"]).optional(),
  mcpLastDiscoveryAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const connectionProfilePayloadSchema = z.object({
  id: z.string().optional(),
  displayName: z.string(),
  baseUrl: z.string(),
  allowLocalHttp: z.boolean().optional(),
  privateNetworkAccess: z.boolean().optional(),
  authStrategy: z.enum(["NONE", "SHARED", "ATOMIC_COOKIE_REFRESH", "OAUTH2_REFRESH"]).optional(),
  tokenUrl: z.string().optional(),
  clientId: z.string().optional(),
  enabled: z.boolean().optional(),
  mcpServerUrl: z.string().nullable().optional(),
  mcpTransport: z.enum(["STREAMABLE_HTTP"]).optional(),
  mcpAuthMode: z.enum(["NONE", "PER_USER"]).optional(),
  mcpAllowedTools: z.array(z.string()).optional(),
});
export const mcpHealthSchema = z.object({ healthy: z.boolean(), status: z.enum(["CONNECTED", "ERROR"]) });
export const mcpExecutionSchema = z.object({
  userId: z.string().nullable(), toolName: z.string(), logicalRequestId: z.string().nullable(),
  conversationId: z.string().nullable(), latencyMs: z.number(), success: z.boolean(),
  errorCategory: z.string().nullable(), createdAt: z.string(),
});
export const mcpServerAdminSchema = z.object({
  tenantId: z.string(), enabled: z.boolean(), maskPersonalData: z.boolean(), maskFields: z.array(z.string()),
  maxResponseBytes: z.number(), rateLimitPerMinute: z.number(), updatedBy: z.string().nullable().optional(), updatedAt: z.string().nullable().optional(), endpoint: z.string().nullable(),
  stats: z.object({ enabled: z.boolean(), executions24h: z.number(), authorizedClients: z.number(), activeSessions: z.number(), activeConnections: z.number(),
    totalRequests: z.number(), successfulExecutions: z.number(), failedExecutions: z.number(), averageResponseTimeMs: z.number(), exposedTools: z.number(),
    endpoint: z.string().nullable(), healthy: z.boolean(), transport: z.string(), authentication: z.string() }),
});
export const mcpServerToolSchema = z.object({
  id: z.string(), source: z.string(), description: z.string(), inputSchema: z.unknown(), enabled: z.boolean(), readOnly: z.boolean(),
  sensitivity: z.enum(["PUBLIC", "INTERNAL", "CONFIDENTIAL", "PERSONAL"]), maskFields: z.array(z.string()),
});
export const mcpServerClientSchema = z.object({ id: z.string(), clientId: z.string(), userId: z.string(), name: z.string(), allowedTools: z.array(z.string()).nullable(), createdAt: z.string(), revokedAt: z.string().nullable(), activeSessions: z.number() });
export const mcpServerSessionSchema = z.object({ id: z.string(), clientId: z.string(), userId: z.string(), createdAt: z.string(), expiresAt: z.string() });
export const mcpServerClientCredentialSchema = z.object({ clientId: z.string(), clientSecret: z.string() });
export const mcpServerLogSchema = z.object({
  id: z.string(), clientId: z.string().nullable(), clientName: z.string().nullable(), userId: z.string().nullable(), userName: z.string().nullable(), toolId: z.string().nullable(),
  timestamp: z.string(), durationMs: z.number().nullable(), status: z.string(), dataMasked: z.boolean(), error: z.string().nullable(), correlationId: z.string(), action: z.string(),
});
export const mcpServerLogsPageSchema = z.object({ page: z.number(), pageSize: z.number(), total: z.number(), totalPages: z.number(), items: z.array(mcpServerLogSchema) });
export const mcpServerToolTestSchema = z.object({ success: z.boolean(), result: z.unknown().nullable(), error: z.string().nullable() });
export const connectionProfileCapabilitiesSchema = z.object({ canManageProfiles: z.boolean(), canApproveDestinations: z.boolean() });
export const privateDestinationApprovalSchema = z.object({
  id: z.string(), hostname: z.string(), port: z.number(), addresses: z.array(z.string()),
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "REVOKED", "SUPERSEDED"]),
  requestedBy: z.string(), requestedAt: z.string(), approvedBy: z.string().nullable(), approvedAt: z.string().nullable(),
  reviewedBy: z.string().nullable(), reviewedAt: z.string().nullable(), revokedBy: z.string().nullable(), revokedAt: z.string().nullable(), expiresAt: z.string().nullable(),
});
export const credentialEncryptionStatusSchema = z.object({ available: z.boolean() });
export const availableUserConnectionSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  authenticationCapabilities: z.object({
    atomicPerUserLogin: z.boolean(),
    oauth2Refresh: z.boolean(),
  }),
});
export const connectionCredentialSchema = z.object({
  id: z.string(),
  profileId: z.string(),
  name: z.string(),
  authStrategy: z.string(),
  tokenExpiresAt: z.string(),
  lastRefreshedAt: z.string().nullable(),
  credentialVersion: z.number(),
  authStatus: z.string(),
});
export const userConnectionStatusSchema = z.object({
  connected: z.boolean(),
  authStatus: z.string(),
  tokenExpiresAt: z.string().nullable(),
  lastRefreshedAt: z.string().nullable(),
});
export const customToolTestResultSchema = z.object({
  success: z.boolean(),
  durationMs: z.number(),
  errorCategory: z.string().nullable(),
  sampleOutput: z.unknown().optional(),
});
export const customToolExecutionSchema = z.object({
  id: z.string(),
  toolId: z.string(),
  toolVersion: z.number(),
  logicalRequestId: z.string(),
  arguments: z.record(z.string(), z.unknown()).nullable().optional(),
  conversationId: z.string().nullable(),
  userId: z.string(),
  latencyMs: z.number().nullable(),
  success: z.boolean(),
  errorCategory: z.string().nullable(),
  isTest: z.boolean(),
  createdAt: z.string(),
});
export const llmProviderSchema = z.object({
  id: z.string(),
  configured: z.boolean(),
  baseUrl: z.string().optional(),
});
export const llmModelSchema = z.object({
  id: z.string(),
  provider: z.string(),
  modelId: z.string(),
  displayName: z.string().nullable().optional(),
  compatible: z.boolean(),
  enabled: z.boolean(),
  source: z.string(),
  available: z.boolean(),
  local: z.boolean(),
  validationStatus: z.string(),
  contextLength: z.number().nullable().optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
});
export const llmCredentialStatusSchema = z.object({
  provider: z.string(),
  configured: z.boolean(),
  source: z.enum(["database", "environment", "none"]),
});
export const llmCredentialTestSchema = z.object({
  provider: z.string(),
  configured: z.boolean(),
  reachable: z.boolean(),
  authenticated: z.boolean(),
  statusCode: z.number().optional(),
});
export const llmActiveModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  fallbackModelId: z.string().nullable().optional(),
  ollamaThink: z.boolean().optional(),
});
export const llmRoleConfigurationSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  source: z.enum(["role", "shared"]),
});
export const llmRoleConfigurationsSchema = z.object({
  router: llmRoleConfigurationSchema,
  planner: llmRoleConfigurationSchema,
  answer: llmRoleConfigurationSchema,
});
export const llmRuntimeSettingsSchema = z.object({
  settings: z.record(z.string(), z.string()),
  secrets: z.record(z.string(), z.boolean()),
});
export const privacyPolicySchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  action: z.string(),
  classification: z.string().optional(),
  source: z.string().optional(),
  sourceId: z.string().optional(),
  provider: z.string().optional(),
  purpose: z.enum(['router', 'planner', 'clarification', 'answer']).optional(),
  documentClassification: z.string().optional(),
  fieldPath: z.string().optional(),
  providerTrust: z.string().optional(),
  tenantId: z.string().optional(),
  terms: z.array(z.string()).optional(),
});
export const privacyConfigurationSchema = z.object({
  classifications: z.array(z.string()),
  actions: z.array(z.string()),
  purposes: z.array(z.string()),
  rules: z.array(privacyPolicySchema),
  sensitiveTerms: z.array(z.string()),
  providerTrust: z.object({
    effectiveEndpoint: z.string().optional(),
    trusted: z.boolean(),
    externalProviders: z.array(z.string()),
  }),
});
export const privacyDiagnosticSchema = z.object({
  createdAt: z.string(),
  requestId: z.string().nullable(),
  executionStage: z.string(),
  providerTrust: z.enum(["LOCAL", "EXTERNAL"]),
  policyDecision: z.string(),
  classifications: z.record(z.string(), z.number()),
  evidenceCounts: z.object({
    total: z.number(),
    documents: z.number(),
    registeredTools: z.number(),
    structured: z.number(),
  }),
  maskedValueCount: z.number(),
  restoredValueCount: z.number(),
  redactedValueCount: z.number(),
  blockedRequestCount: z.number(),
  durationMs: z.number(),
});
export const privacyDiagnosticsSchema = z.array(privacyDiagnosticSchema);
export const privacyDocumentClassificationSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  filename: z.string(),
  privacyClassification: z.string(),
  createdAt: z.string().optional(),
});
export const privacyDocumentClassificationsSchema = z.object({
  documents: z.array(privacyDocumentClassificationSchema),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
});
export const llmUsageBucketSchema = z.object({
  period: z.string(),
  provider: z.string().nullable(),
  modelId: z.string().nullable(),
  invocations: z.number(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  averageTokensPerInvocation: z.number().nullable().optional(),
  cachedTokens: z.number().nullable().optional(),
  reasoningTokens: z.number().nullable().optional(),
  missingUsageCount: z.number().optional(),
  failedInvocations: z.number().optional(),
  fallbackInvocations: z.number().optional(),
  averageLatencyMs: z.number().nullable().optional(),
});
export const llmUsageAnalyticsSchema = z.object({
  timezone: z.string(),
  from: z.string(),
  to: z.string(),
  groupBy: z.string(),
  data: z.array(llmUsageBucketSchema),
});
export const llmUsageLogSchema = z.object({
  id: z.string(),
  provider: z.string(),
  configuredModelId: z.string().nullable(),
  modelId: z.string(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  cachedTokens: z.number().nullable(),
  reasoningTokens: z.number().nullable(),
  usageSource: z.string().nullable(),
  accuracy: z.string(),
  userId: z.string().nullable(),
  conversationId: z.string().nullable(),
  logicalRequestId: z.string(),
  invocationId: z.string(),
  status: z.string(),
  latencyMs: z.number().nullable(),
  errorCategory: z.string().nullable(),
  createdAt: z.string(),
});
export const llmUsageLogsSchema = z.object({
  data: z.array(llmUsageLogSchema),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});
export const documentSummarySchema = z.object({
  id: z.string(),
  filename: z.string(),
  fileType: z.string(),
  status: z.enum([...APP_DOCUMENT_STATUS_VALUES, "completed"]),
  stage: z.string(),
  progress: z.number().nullable(),
  jobId: z.string().nullable(),
  retryCount: z.number(),
  failureCode: z.string().nullable(),
  fileSize: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  downloadAvailable: z.boolean().optional(),
});
export const documentVersionSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  tenantId: z.string(),
  versionNumber: z.number(),
  filename: z.string(),
  checksum: z.string().nullable(),
  fileSize: z.number(),
  mimeType: z.string(),
  uploadedAt: z.string(),
  uploadedBy: z.string().nullable(),
  status: z.enum(APP_DOCUMENT_VERSION_STATUS_VALUES),
  indexedChunkCount: z.number(),
  chunkingStrategy: z.string().nullable(),
  chunkerVersion: z.string().nullable(),
  embeddingModel: z.string().nullable(),
  embeddingDimensions: z.number().nullable(),
  jobId: z.string().nullable(),
  cancelRequested: z.boolean(),
  publishRequested: z.boolean(),
  replacementReason: z.string().nullable(),
  indexGeneration: z.number(),
  activeIndexGeneration: z.number().nullable(),
  contentAvailable: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  active: z.boolean().optional(),
});
export const documentVersionsResponseSchema = z.object({
  documentId: z.string(),
  activeVersionId: z.string().nullable(),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  versions: z.array(documentVersionSchema),
});
export const documentActionResponseSchema = z
  .object({
    id: z.string().optional(),
    documentId: z.string().optional(),
    versionId: z.string().optional(),
    activeVersionId: z.string().nullable().optional(),
    jobId: z.string().optional(),
    versionNumber: z.number().optional(),
    indexGeneration: z.number().optional(),
    status: z.string(),
  })
  .passthrough();
export const documentRemovalResponseSchema = z.object({
  id: z.string(),
  status: z.enum(["removed", "cancelling"]),
});
export const progressStageSchema = z.object({
  id: z.string(),
  stage: z.string(),
  status: z.string(),
  attempt: z.number(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  elapsedMs: z.number(),
  completedUnits: z.number().nullable(),
  remainingUnits: z.number().nullable().optional(),
  totalUnits: z.number().nullable(),
  unit: z.string().nullable(),
  stagePercent: z.number().nullable(),
  unitsPerSecond: z.number().nullable(),
  embeddingDurationMs: z.number().nullable(),
  embeddingChunksPerSecond: z.number().nullable(),
  failureCode: z.string().nullable(),
});
export const jobSnapshotSchema = z.object({
  jobId: z.string().nullable(),
  documentId: z.string(),
  status: z.enum([...APP_DOCUMENT_STATUS_VALUES, "completed"]),
  stage: z.string(),
  progress: z.number().nullable(),
  progressDetails: z.object({
    stage: z.string(),
    status: z.string(),
    stagePercent: z.number().nullable(),
    overallPercent: z.number().nullable(),
    completedUnits: z.number().nullable(),
    remainingUnits: z.number().nullable().optional(),
    totalUnits: z.number().nullable(),
    unitsPerSecond: z.number().nullable().optional(),
    unit: z.string().nullable(),
    attempt: z.number(),
    retryCount: z.number(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    elapsedMs: z.number().nullable(),
    etaMs: z.number().nullable(),
    stages: z.array(progressStageSchema),
  }),
  queue: z.object({
    state: z.string(),
    consistency: z.enum(["consistent", "transitioning", "unknown"]),
    attemptsMade: z.number().nullable(),
    attemptsMax: z.number().nullable(),
  }),
  retryCount: z.number(),
  failureCode: z.string().nullable(),
  fileSize: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
});
export const jobEventSchema = z.object({
  jobId: z.string().nullable().optional(),
  documentId: z.string().optional(),
  status: z.string(),
  stage: z.string().optional(),
  progress: z.number().nullable().optional(),
  progressDetails: jobSnapshotSchema.shape.progressDetails.optional(),
  failureCode: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  attempt: z.number().optional(),
  id: z.string().optional(),
});
export const searchResponseSchema = z.object({
  query: z.string(),
  hits: z.array(
    z.object({
      content: z.string(),
      score: z.number(),
      sourceRef: z.string(),
      citation: z.object({
        documentId: z.string(),
        filename: z.string(),
        bucketId: z.string(),
        chunkIndex: z.number(),
        chunkCount: z.number(),
        location: z.string().optional(),
        documentVersionId: z.string().optional(),
        chunkId: z.string().optional(),
        contentHash: z.string().optional(),
        paragraphStart: z.number().optional(),
        paragraphEnd: z.number().optional(),
      }),
    }),
  ),
  timing: z.object({
    embeddingMs: z.number(),
    retrievalMs: z.number(),
    searchMs: z.number(),
  }),
});
export const verifiedSourceSchema = z.object({
  citationId: z.string().optional(),
  documentId: z.string(),
  filename: z.string(),
  sourceRef: z.string(),
  chunkIndex: z.number(),
  documentVersionId: z.string().optional(),
  chunkId: z.string().optional(),
  pageNumber: z.number().optional(),
  location: z.string().optional(),
  headingPath: z.array(z.string()).optional(),
  paragraphStart: z.number().optional(),
  paragraphEnd: z.number().optional(),
  sheetName: z.string().optional(),
  rowStart: z.number().optional(),
  rowEnd: z.number().optional(),
  rowNumbers: z.array(z.number()).optional(),
  cellRange: z.string().optional(),
  cellRefs: z.array(z.string()).optional(),
  matchedCell: z.string().optional(),
});
export const evidenceReferenceSchema = z.object({
  claimIndex: z.number().int().nonnegative(),
  evidenceIds: z.array(z.string()),
  citationIds: z.array(z.string()),
  sources: z.array(verifiedSourceSchema),
});
export const agentAnswerSchema = z.object({
  answer: z.string(),
  sources: z.array(verifiedSourceSchema),
  evidenceReferences: z.array(evidenceReferenceSchema).default([]),
  toolsCalled: z.array(z.string()),
  citationValidation: z.enum(["valid", "no-evidence", "fallback"]),
  conversationId: z.string(),
  timing: z.record(z.string(), z.number().nullable()),
  requestId: z.string().optional(),
  outcome: z.string().optional(),
});
// UI adapter DTOs are intentionally separate from the backend wire contracts.
export const jobStatusSchema = z.object({
  id: z.string().optional(),
  jobId: z.string().nullable(),
  status: z.enum([...APP_DOCUMENT_STATUS_VALUES, "completed"]),
  progress: z.object({
    processed: z.number(),
    total: z.number().nullable(),
    percent: z.number().nullable(),
  }),
  errorCode: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  attempt: z.number(),
  stage: z.string().optional(),
  progressDetails: jobSnapshotSchema.shape.progressDetails.optional(),
});
export const createdJobSchema = z.object({
  jobId: z.string(),
  documentId: z.string(),
  versionId: z.string().optional(),
  status: z.string(),
  duplicate: z.boolean(),
  filename: z.string().optional(),
  progress: z.object({
    processed: z.number(),
    total: z.number().nullable(),
    percent: z.number().nullable(),
  }),
});
export const searchHitSchema = z.object({
  content: z.string(),
  score: z.number(),
  sourceRef: z.string().optional(),
  citation: z.object({
    source: z.string().nullable().optional(),
    documentId: z.string().optional(),
    documentVersionId: z.string().optional(),
    sourceRef: z.string().optional(),
    chunkIndex: z.number().optional(),
    location: z.string().nullable().optional(),
    sheet: z.string().nullable().optional(),
    rowStart: z.number().nullable().optional(),
    rowEnd: z.number().nullable().optional(),
    sourceRange: z.string().nullable().optional(),
    section: z.string().nullable().optional(),
    lineStart: z.number().nullable().optional(),
    lineEnd: z.number().nullable().optional(),
    paragraphStart: z.number().nullable().optional(),
    paragraphEnd: z.number().nullable().optional(),
  }),
});
export const agentMessageStatusSchema = z.enum([
  "processing",
  "completed",
  "interrupted",
  "failed",
  "complete",
]);
export const agentMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  status: agentMessageStatusSchema.default("completed"),
  stage: z.string().nullable().optional(),
  citations: z
    .array(
      z.object({
        source: z.string(),
        citationId: z.string().optional(),
        documentId: z.string().optional(),
        documentVersionId: z.string().optional(),
        sourceRef: z.string().optional(),
        chunkIndex: z.number().optional(),
        pageNumber: z.number().optional(),
        location: z.string().nullable().optional(),
        headingPath: z.array(z.string()).optional(),
        sheet: z.string().nullable().optional(),
        sheetName: z.string().nullable().optional(),
        rowStart: z.number().nullable().optional(),
        rowEnd: z.number().nullable().optional(),
        rowNumbers: z.array(z.number()).optional(),
        cellRange: z.string().nullable().optional(),
        cellRefs: z.array(z.string()).optional(),
        matchedCell: z.string().nullable().optional(),
        sourceRange: z.string().nullable().optional(),
        section: z.string().nullable().optional(),
        lineStart: z.number().nullable().optional(),
        lineEnd: z.number().nullable().optional(),
        paragraphStart: z.number().nullable().optional(),
        paragraphEnd: z.number().nullable().optional(),
      }),
    )
    .default([]),
  evidenceReferences: z.array(evidenceReferenceSchema).default([]),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  createdAt: z.string(),
});
export const conversationLastMessageSchema = z
  .object({
    id: z.string().optional(),
    role: z.enum(["user", "assistant"]).optional(),
    content: z.string().nullable().optional(),
    status: agentMessageStatusSchema,
    stage: z.string().nullable().optional(),
  })
  .passthrough();
export const conversationSchema = z.object({
  id: z.string(),
  title: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  lastMessage: conversationLastMessageSchema.nullable().optional(),
  messages: z.array(agentMessageSchema).optional(),
  messagesNextCursor: z.string().nullable().optional(),
});
export const conversationPageSchema = z.object({
  conversations: z.array(conversationSchema),
  nextCursor: z.string().nullable().optional(),
});
export const streamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("complete"), message: agentMessageSchema }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export const documentSchema = z.object({
  id: z.string(),
  jobId: z.string().nullable(),
  fileName: z.string(),
  sizeBytes: z.number().nullable(),
  uploadedAt: z.string(),
  uploadedBy: z.string(),
  status: z.enum([...APP_DOCUMENT_STATUS_VALUES, "completed"]),
  active: z.boolean(),
  downloadAvailable: z.boolean(),
});
export const documentListMetaSchema = z.object({
  page: z.number(),
  limit: z.number(),
  count: z.number(),
  total: z.number(),
  totalPages: z.number(),
  hasNextPage: z.boolean(),
  hasPreviousPage: z.boolean(),
  filters: z.object({
    search: z.string(),
    status: z.string().nullable(),
    fileType: z.string().nullable(),
  }),
});
export const documentListSchema = z.object({
  documents: z.array(documentSummarySchema),
  meta: documentListMetaSchema,
});
export const historyEntrySchema = z.object({
  id: z.string(),
  query: z.string(),
  resultCount: z.number(),
  createdAt: z.string(),
});
export const historyPageSchema = z.object({
  history: z.array(historyEntrySchema),
  nextCursor: z.string().nullable(),
});
export type JobProgressDto = z.infer<typeof jobStatusSchema.shape.progress>;
export type JobStatusDto = z.infer<typeof jobStatusSchema>;
export type JobEventDto = z.infer<typeof jobEventSchema>;
export type CreatedJobDto = z.infer<typeof createdJobSchema>;
export type SearchHitDto = z.infer<typeof searchHitSchema>;
export type AgentMessageDto = z.infer<typeof agentMessageSchema>;
export type ConversationDto = z.infer<typeof conversationSchema>;
export type DocumentDto = z.infer<typeof documentSchema>;
export type SearchHistoryDto = z.infer<typeof historyEntrySchema>;
export type TenantMember = z.infer<typeof tenantMemberSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type AssignableTenantRole = z.infer<typeof assignableTenantRoleSchema>;

export interface WorkerHealth {
  workerId: string;
  pid?: number;
  host?: string;
  queue?: string;
  activity?: string;
  heartbeatAt?: string;
  lastHeartbeatAt?: string;
  heartbeatAgeMs?: number;
  process?: { cpuPercent: number; rssBytes: number; heapUsedBytes: number };
  hostMemory?: { totalBytes: number; freeBytes: number };
  status: string;
  health: string;
  metricScope?: Record<string, string>;
}
export interface WorkerOverview {
  queue: {
    waiting: number;
    active: number;
    completedRetained: number;
    failedRetained: number;
    delayed: number;
    paused: number;
    totalsBasis: string;
  };
  workers: WorkerHealth[];
  tenantDocumentStates: Record<string, number>;
}
export interface WorkerJob {
  id: string;
  jobId: string | null;
  filename: string;
  status: string;
  stage: string;
  retryCount: number;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
export interface WorkerJobsPage {
  page: number;
  limit: number;
  total: number;
  jobs: WorkerJob[];
}
export interface WorkerJobDetail extends WorkerJob {
  progressEvents: Array<{
    id: string;
    stage: string;
    status: string;
    attempt: number;
    startedAt: string;
    finishedAt: string | null;
    completedUnits: number | null;
    totalUnits: number | null;
    unit: string | null;
    failureCode: string | null;
  }>;
  queue: {
    state: string;
    attemptsMade: number | null;
    attemptsMax: number | null;
  };
}
export interface WorkerMetrics {
  window: { minutes: number; since: string };
  retainedCounts: Record<string, number>;
  windowMetrics: {
    sampleSize: number;
    sampleLimit: number;
    throughputPerMinute: number;
    retries: number;
    averageQueueWaitMs: number | null;
    averageProcessingMs: number | null;
    failureRate: number | null;
  };
  resourceScope: string;
}
export interface WorkerEvents {
  hours: number;
  events: Array<{
    id: string;
    documentId: string;
    jobId: string;
    attempt: number;
    stage: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    completedUnits: number | null;
    totalUnits: number | null;
    embeddingDurationMs: number | null;
    unit: string | null;
    failureCode: string | null;
  }>;
}
