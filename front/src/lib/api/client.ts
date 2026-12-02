import axios, {
  type AxiosProgressEvent,
  type InternalAxiosRequestConfig,
} from "axios";
import { appConfig } from "../config/brand";
import { session, type AuthResponse } from "../auth/session";
import { ApiError, normalizeApiError } from "./errors";
import {
  addTenantMemberResponseSchema,
  agentAnswerSchema,
  assignableTenantRoleSchema,
  authMeResponseSchema,
  authResponseSchema,
  changeTenantMemberRoleResponseSchema,
  customToolConnectionSchema,
  mcpHealthSchema,
  mcpExecutionSchema,
  mcpServerAdminSchema,
  mcpServerToolSchema,
  mcpServerClientSchema,
  mcpServerSessionSchema,
  mcpServerLogSchema,
  mcpServerClientCredentialSchema,
  mcpServerLogsPageSchema,
  mcpServerToolTestSchema,
  availableUserConnectionSchema,
  connectionCredentialSchema,
  credentialEncryptionStatusSchema,
  connectionProfilePayloadSchema,
  connectionProfileCapabilitiesSchema,
  privateDestinationApprovalSchema,
  customToolExecutionSchema,
  customToolPayloadSchema,
  customToolSchema,
  customToolTestResultSchema,
  conversationPageSchema,
  documentActionResponseSchema,
  documentRemovalResponseSchema,
  documentListSchema,
  documentSummarySchema,
  documentVersionSchema,
  documentVersionsResponseSchema,
  evidenceReferenceSchema,
  healthResponseSchema,
  jobSnapshotSchema,
  llmActiveModelSchema,
  llmCredentialStatusSchema,
  llmCredentialTestSchema,
  llmModelSchema,
  llmProviderSchema,
  llmRoleConfigurationsSchema,
  llmRuntimeSettingsSchema,
  privacyConfigurationSchema,
  privacyDiagnosticsSchema,
  privacyDocumentClassificationSchema,
  privacyDocumentClassificationsSchema,
  llmUsageAnalyticsSchema,
  llmUsageLogsSchema,
  searchResponseSchema,
  tenantMemberSchema,
  userConnectionStatusSchema,
  type AgentMessageDto,
  type AssignableTenantRole,
  type ConversationDto,
  type CreatedJobDto,
  type DocumentDto,
  type HealthResponse,
  type JobStatusDto,
  type SearchHitDto,
  type TenantMember,
} from "./schemas";
export { ApiError } from "./errors";

export type SearchHit = SearchHitDto;
export type CreatedJob = CreatedJobDto & { document: SitePilotDocument };
export type JobStatus = JobStatusDto;
export type AgentMessage = AgentMessageDto;
export type Conversation = ConversationDto;
export type SitePilotDocument = DocumentDto;
export type PrivacyConfiguration = z.infer<typeof privacyConfigurationSchema>;
export type PrivacyPolicy = PrivacyConfiguration["rules"][number];
export type PrivacyDiagnostic = z.infer<typeof privacyDiagnosticsSchema>[number];
export type PrivacyDocumentClassification = z.infer<typeof privacyDocumentClassificationSchema>;
export type DocumentVersion = z.infer<typeof documentVersionSchema>;
export type CustomTool = z.infer<typeof customToolSchema>;
export type CustomToolPayload = z.infer<typeof customToolPayloadSchema>;
export type CustomToolConnection = z.infer<typeof customToolConnectionSchema>;
export type McpExecution = z.infer<typeof mcpExecutionSchema>;
export type McpServerAdmin = z.infer<typeof mcpServerAdminSchema>;
export type McpServerTool = z.infer<typeof mcpServerToolSchema>;
export type McpServerClient = z.infer<typeof mcpServerClientSchema>;
export type McpServerSession = z.infer<typeof mcpServerSessionSchema>;
export type McpServerLog = z.infer<typeof mcpServerLogSchema>;
export type McpServerLogsPage = z.infer<typeof mcpServerLogsPageSchema>;
export type AvailableUserConnection = z.infer<typeof availableUserConnectionSchema>;
export type ConnectionProfilePayload = z.infer<typeof connectionProfilePayloadSchema>;
export type ConnectionProfileCapabilities = z.infer<typeof connectionProfileCapabilitiesSchema>;
export type PrivateDestinationApproval = z.infer<typeof privateDestinationApprovalSchema>;
export type CreateConnectionProfilePayload = ConnectionProfilePayload & { id: string };
export type ConnectionCredential = z.infer<typeof connectionCredentialSchema>;
export type UserConnectionStatus = z.infer<typeof userConnectionStatusSchema>;
export type CustomToolExecution = z.infer<typeof customToolExecutionSchema>;
export type CustomToolTestResult = z.infer<typeof customToolTestResultSchema>;
export type AgentRunCancelStatus =
  | "cancelling"
  | "cancelled"
  | "finishing"
  | "completed"
  | "already-terminal"
  | "not-found"
  | "unauthorized"
  | "unknown";
export interface AgentService {
  searchDocuments(query: string, signal?: AbortSignal): Promise<SearchHit[]>;
}
const baseURL = appConfig.apiBaseUrl;
const providerFailureCodes = new Set([
  "QUOTA_EXCEEDED", "RATE_LIMITED", "TIMEOUT", "CONNECTION_FAILED",
  "MODEL_UNAVAILABLE", "PROVIDER_UNAVAILABLE", "PROVIDER_AUTH_FAILED",
  "PROVIDER_CREDITS_EXHAUSTED", "INVALID_MODEL_OUTPUT", "TOOL_EXECUTION_FAILED",
]);
export const http = axios.create({
  baseURL,
  timeout: 30_000,
  withCredentials: true,
  headers: { Accept: "application/json" },
});
let refreshPromise: Promise<boolean> | null = null;
async function refreshAccessToken() {
  if (!refreshPromise)
    refreshPromise = (async () => {
      try {
        const response = await axios.post<AuthResponse>(
          `${baseURL}/api/auth/refresh`,
          undefined,
          { withCredentials: true, timeout: 15000 },
        );
        const valid = authResponseSchema.safeParse(response.data);
        if (!valid.success) throw new Error("Invalid refresh response");
        session.setAuth(valid.data);
        return true;
      } catch {
        session.clear();
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  return refreshPromise;
}
export const refreshSession = refreshAccessToken;
http.interceptors.request.use((config) => {
  const token = session.getAccessToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
http.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      const config = error.config as
        (InternalAxiosRequestConfig & { _authRetried?: boolean }) | undefined;
      const url = config?.url ?? "";
      if (
        config &&
        !config._authRetried &&
        !/\/api\/auth\/(login|register|refresh|logout)/.test(url)
      ) {
        config._authRetried = true;
        if (await refreshAccessToken()) {
          const token = session.getAccessToken();
          if (token) config.headers.Authorization = `Bearer ${token}`;
          return http.request(config);
        }
        session.clear();
      }
    }
    return Promise.reject(normalizeApiError(error));
  },
);
function requireBase() {
  if (!baseURL && !import.meta.env.DEV)
    throw new ApiError(
      "Set VITE_API_BASE_URL to the browser-accessible API origin.",
    );
}
function parseJob(value: unknown): JobStatus {
  const x = jobSnapshotSchema.parse(value);
  return {
    ...x,
    progress: {
      processed: x.progressDetails.completedUnits ?? 0,
      total: x.progressDetails.totalUnits,
      percent: x.progressDetails.overallPercent,
    },
    errorCode: x.failureCode ?? undefined,
    attempt: x.progressDetails.attempt,
    stage: x.stage,
  };
}
function parseCreated(value: unknown): CreatedJob {
  const parsed = uploadResponseSchema.safeParse(value);
  if (!parsed.success)
    throw new ApiError(
      `Upload response does not match the ${appConfig.name} API contract.`,
    );
  const x = parsed.data;
  const d = x.document;
  const jobId = x.version?.jobId ?? d.jobId;
  if (!jobId)
    throw new ApiError(
      "The backend accepted the upload without returning a job ID.",
    );
  const status = x.version?.status ?? d.status;
  return {
    jobId,
    documentId: d.id,
    versionId: x.version?.id,
    status,
    duplicate: x.duplicate,
    filename: d.filename,
    progress: { processed: 0, total: null, percent: d.progress },
    document: {
      id: d.id,
      jobId: d.jobId,
      fileName: d.filename,
      sizeBytes: d.fileSize,
      uploadedAt: d.createdAt,
      uploadedBy: "",
      status: d.status,
      active: d.status === "ready" || d.status === "completed",
      downloadAvailable: d.downloadAvailable ?? false,
    },
  };
}
import { z } from "zod";
const uploadResponseSchema = z.object({
  document: documentSummarySchema,
  duplicate: z.boolean(),
  version: z
    .object({
      id: z.string().optional(),
      jobId: z.string().nullable().optional(),
      status: z.string().optional(),
    })
    .passthrough()
    .optional(),
});
function toSearchHit(
  hit: z.infer<typeof searchResponseSchema>["hits"][number],
): SearchHit {
  return {
    content: hit.content,
    score: hit.score,
    sourceRef: hit.sourceRef,
    citation: {
      source: hit.citation.filename,
      documentId: hit.citation.documentId,
      documentVersionId: hit.citation.documentVersionId,
      chunkIndex: hit.citation.chunkIndex,
      sourceRef: hit.sourceRef,
      location: hit.citation.location ?? null,
      paragraphStart: hit.citation.paragraphStart,
      paragraphEnd: hit.citation.paragraphEnd,
    },
  };
}
function toMessage(
  id: string,
  role: "user" | "assistant",
  content: string,
  citations: AgentMessage["citations"] = [],
  evidenceReferences: AgentMessage["evidenceReferences"] = [],
): AgentMessage {
  return {
    id,
    role,
    content,
    status: "complete",
    citations,
    evidenceReferences,
    createdAt: new Date().toISOString(),
  };
}
function citationsFromEvidenceReferences(
  references: z.infer<typeof evidenceReferenceSchema>[],
): AgentMessage["citations"] {
  const citations = new Map<string, AgentMessage["citations"][number]>();
  for (const { sources } of references) {
    for (const source of sources) {
      const citation = {
        source: source.filename,
        citationId: source.citationId,
        documentId: source.documentId,
        documentVersionId: source.documentVersionId,
        sourceRef: source.sourceRef,
        chunkIndex: source.chunkIndex,
        pageNumber: source.pageNumber,
        location: source.location ?? null,
        headingPath: source.headingPath,
        sheet: source.sheetName ?? null,
        sheetName: source.sheetName,
        rowStart: source.rowStart ?? null,
        rowEnd: source.rowEnd ?? null,
        rowNumbers: source.rowNumbers,
        cellRange: source.cellRange ?? null,
        cellRefs: source.cellRefs,
        matchedCell: source.matchedCell ?? null,
        paragraphStart: source.paragraphStart,
        paragraphEnd: source.paragraphEnd,
      };
      citations.set(source.citationId ?? `${source.documentId}:${source.chunkIndex}`, citation);
    }
  }
  return [...citations.values()];
}
const conversationIdsKey = () => {
  const i = session.getState()?.identity;
  return `sitepilot:conversationIds:${i?.tenantId ?? ""}:${i?.userId ?? ""}`;
};
function savedConversationIds(): string[] {
  try {
    const key = conversationIdsKey();
    const stored = localStorage.getItem(key);
    const legacy = stored === null ? sessionStorage.getItem(key) : null;
    const value = JSON.parse(stored ?? legacy ?? "[]");
    const ids = Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
    if (stored === null && legacy !== null)
      localStorage.setItem(key, JSON.stringify(ids));
    return ids;
  } catch {
    return [];
  }
}
function rememberConversation(id: string) {
  const ids = [id, ...savedConversationIds().filter((x) => x !== id)].slice(
    0,
    30,
  );
  localStorage.setItem(conversationIdsKey(), JSON.stringify(ids));
}
function forgetConversation(id: string) {
  localStorage.setItem(
    conversationIdsKey(),
    JSON.stringify(savedConversationIds().filter((saved) => saved !== id)),
  );
}
export const api = {
  async currentAccount(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/auth/me", { signal });
    const parsed = authMeResponseSchema.safeParse(data);
    if (!parsed.success)
      throw new ApiError(
        `Account response does not match the ${appConfig.name} API contract.`,
      );
    return parsed.data;
  },
  async customToolConnections(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/agent/custom-tools/connections", {
      signal,
    });
    return z.array(customToolConnectionSchema).parse(data);
  },
  async customToolConnectionCapabilities(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/agent/custom-tools/connections/capabilities", { signal });
    return connectionProfileCapabilitiesSchema.parse(data);
  },
  async customToolCredentialEncryptionStatus(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(
      "/api/agent/custom-tools/connections/encryption-status",
      { signal },
    );
    return credentialEncryptionStatusSchema.parse(data);
  },
  async availableUserConnections(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/agent/custom-tools/connections/available", { signal });
    return z.array(availableUserConnectionSchema).parse(data);
  },
  async createCustomToolConnection(payload: CreateConnectionProfilePayload) {
    requireBase();
    const { data } = await http.post("/api/agent/custom-tools/connections", payload);
    return customToolConnectionSchema.parse(data);
  },
  async updateCustomToolConnection(id: string, payload: Omit<ConnectionProfilePayload, "id">) {
    requireBase();
    const { data } = await http.put(
      `/api/agent/custom-tools/connections/${encodeURIComponent(id)}`,
      payload,
    );
    return customToolConnectionSchema.parse(data);
  },
  async testMcpConnection(id: string) {
    requireBase();
    const { data } = await http.post(`/api/agent/custom-tools/connections/${encodeURIComponent(id)}/mcp/test`);
    return mcpHealthSchema.parse(data);
  },
  async discoverMcpTools(id: string) {
    requireBase();
    const { data } = await http.post(`/api/agent/custom-tools/connections/${encodeURIComponent(id)}/mcp/discover`);
    return customToolConnectionSchema.parse(data);
  },
  async mcpExecutionLogs(id: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(`/api/agent/custom-tools/connections/${encodeURIComponent(id)}/mcp/logs`, { signal });
    return z.array(mcpExecutionSchema).parse(data);
  },
  async mcpServerAdmin(signal?: AbortSignal) {
    requireBase(); const { data } = await http.get("/api/admin/mcp-server", { signal }); return mcpServerAdminSchema.parse(data);
  },
  async updateMcpServerSettings(payload: Partial<Pick<McpServerAdmin, "enabled" | "maskPersonalData" | "maskFields" | "maxResponseBytes" | "rateLimitPerMinute">>) {
    requireBase(); const { data } = await http.put("/api/admin/mcp-server", payload); return mcpServerAdminSchema.parse(data);
  },
  async mcpServerTools(signal?: AbortSignal) {
    requireBase(); const { data } = await http.get("/api/admin/mcp-server/tools", { signal }); return z.array(mcpServerToolSchema).parse(data);
  },
  async updateMcpServerTool(id: string, payload: Pick<McpServerTool, "enabled" | "readOnly" | "sensitivity" | "maskFields">) {
    requireBase(); const { data } = await http.put(`/api/admin/mcp-server/tools/${encodeURIComponent(id)}`, payload); return mcpServerToolSchema.parse(data);
  },
  async testMcpServerTool(id: string, args: unknown) {
    requireBase(); const { data } = await http.post(`/api/admin/mcp-server/tools/${encodeURIComponent(id)}/test`, { args }); return mcpServerToolTestSchema.parse(data);
  },
  async mcpServerClients(signal?: AbortSignal) {
    requireBase(); const { data } = await http.get("/api/admin/mcp-server/clients", { signal }); return z.array(mcpServerClientSchema).parse(data);
  },
  async createMcpServerClient(name: string, allowedTools: string[]) {
    requireBase(); const { data } = await http.post("/api/admin/mcp-server/clients", { name, allowedTools }); return mcpServerClientCredentialSchema.parse(data);
  },
  async updateMcpServerClient(id: string, allowedTools: string[]) {
    requireBase(); const { data } = await http.put(`/api/admin/mcp-server/clients/${encodeURIComponent(id)}`, { allowedTools }); return z.object({ id: z.string(), allowedTools: z.array(z.string()) }).parse(data);
  },
  async revokeMcpServerClient(id: string) {
    requireBase(); const { data } = await http.delete(`/api/admin/mcp-server/clients/${encodeURIComponent(id)}`); return z.object({ revoked: z.boolean() }).parse(data);
  },
  async mcpServerSessions(signal?: AbortSignal) {
    requireBase(); const { data } = await http.get("/api/admin/mcp-server/sessions", { signal }); return z.array(mcpServerSessionSchema).parse(data);
  },
  async revokeMcpServerSession(id: string) {
    requireBase(); const { data } = await http.delete(`/api/admin/mcp-server/sessions/${encodeURIComponent(id)}`); return z.object({ revoked: z.boolean() }).parse(data);
  },
  async mcpServerLogs(filters: { page: number; pageSize: number; from?: string; to?: string; clientId?: string; toolId?: string; status?: string }, signal?: AbortSignal) {
    requireBase(); const { data } = await http.get("/api/admin/mcp-server/logs/search", { params: filters, signal }); return mcpServerLogsPageSchema.parse(data);
  },
  async requestPrivateDestinationApproval(id: string) {
    requireBase();
    const { data } = await http.post(`/api/agent/custom-tools/connections/${encodeURIComponent(id)}/destination-approval/request`);
    return privateDestinationApprovalSchema.parse(data);
  },
  async decidePrivateDestinationApproval(id: string, action: "approve" | "reject" | "revoke") {
    requireBase();
    const { data } = await http.post(`/api/agent/custom-tools/connections/${encodeURIComponent(id)}/destination-approval/${action}`);
    return privateDestinationApprovalSchema.parse(data);
  },
  async deleteCustomToolConnection(id: string) {
    requireBase();
    const { data } = await http.delete(
      `/api/agent/custom-tools/connections/${encodeURIComponent(id)}`,
    );
    return z.object({ id: z.string(), deleted: z.literal(true) }).parse(data);
  },
  async customToolConnectionCredentials(profile: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(
      `/api/agent/custom-tools/connections/${encodeURIComponent(profile)}/credentials`,
      { signal },
    );
    return z.array(connectionCredentialSchema).parse(data);
  },
  async loginCustomToolConnection(profile: string, name: string, email: string, password: string) {
    requireBase();
    const { data } = await http.post(
      `/api/agent/custom-tools/connections/${encodeURIComponent(profile)}/credentials/login`,
      { name, email, password },
    );
    return connectionCredentialSchema.parse(data);
  },
  async connectAtomic(profile: string, email: string, password: string) {
    requireBase();
    const { data } = await http.post(
      `/api/agent/custom-tools/connections/${encodeURIComponent(profile)}/connect/atomic`,
      { email, password },
    );
    return userConnectionStatusSchema.parse(data);
  },
  async userConnectionStatus(profile: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(
      `/api/agent/custom-tools/connections/${encodeURIComponent(profile)}/status`,
      { signal },
    );
    return userConnectionStatusSchema.parse(data);
  },
  async disconnectCustomToolConnection(profile: string) {
    requireBase();
    const { data } = await http.delete(
      `/api/agent/custom-tools/connections/${encodeURIComponent(profile)}/disconnect`,
    );
    return userConnectionStatusSchema.parse(data);
  },
  async customTools(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/agent/custom-tools", { signal });
    return z.array(customToolSchema).parse(data);
  },
  async customTool(id: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(
      `/api/agent/custom-tools/${encodeURIComponent(id)}`,
      { signal },
    );
    return customToolSchema.parse(data);
  },
  async createCustomTool(payload: CustomToolPayload) {
    requireBase();
    const { data } = await http.post("/api/agent/custom-tools", payload);
    return customToolSchema.parse(data);
  },
  async updateCustomTool(id: string, payload: CustomToolPayload) {
    requireBase();
    const { data } = await http.put(
      `/api/agent/custom-tools/${encodeURIComponent(id)}`,
      payload,
    );
    return customToolSchema.parse(data);
  },
  async setCustomToolEnabled(id: string, enabled: boolean) {
    requireBase();
    const { data } = await http.patch(
      `/api/agent/custom-tools/${encodeURIComponent(id)}/enabled`,
      { enabled },
    );
    return customToolSchema.parse(data);
  },
  async archiveCustomTool(id: string) {
    requireBase();
    const { data } = await http.delete(
      `/api/agent/custom-tools/${encodeURIComponent(id)}`,
    );
    return z.object({ id: z.string(), archived: z.literal(true) }).parse(data);
  },
  async testCustomTool(id: string, sampleInput: Record<string, unknown>) {
    requireBase();
    const { data } = await http.post(
      `/api/agent/custom-tools/${encodeURIComponent(id)}/test`,
      { sampleInput },
    );
    return customToolTestResultSchema.parse(data);
  },
  async customToolExecutions(
    id: string,
    limit = 50,
    offset = 0,
    signal?: AbortSignal,
  ) {
    requireBase();
    const { data } = await http.get(
      `/api/agent/custom-tools/${encodeURIComponent(id)}/executions`,
      { params: { limit, offset }, signal },
    );
    return z.array(customToolExecutionSchema).parse(data);
  },
  async llmProviders(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/providers", { signal });
    return z.array(llmProviderSchema).parse(data);
  },
  async saveLlmCredential(
    provider: "google" | "openai" | "openrouter",
    apiKey: string,
  ) {
    requireBase();
    const { data } = await http.put(
      `/api/llm/providers/${provider}/credential`,
      { apiKey },
    );
    return llmCredentialStatusSchema.parse(data);
  },
  async revokeLlmCredential(provider: "google" | "openai" | "openrouter") {
    requireBase();
    const { data } = await http.delete(
      `/api/llm/providers/${provider}/credential`,
    );
    return llmCredentialStatusSchema.parse(data);
  },
  async testLlmProvider(provider: "google" | "openai" | "openrouter") {
    requireBase();
    const { data } = await http.post(`/api/llm/providers/${provider}/test`);
    return llmCredentialTestSchema.parse(data);
  },
  async llmModels(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/models", { signal });
    return z.array(llmModelSchema).parse(data);
  },
  async syncLlmModels() {
    requireBase();
    const { data } = await http.post("/api/llm/models/sync");
    return z.array(llmModelSchema).parse(data);
  },
  async addLlmModel(modelId: string) {
    requireBase();
    const { data } = await http.post("/api/llm/models", {
      provider: "google",
      modelId,
    });
    return llmModelSchema.parse(data);
  },
  async updateLlmModel(id: string, enabled: boolean) {
    requireBase();
    const { data } = await http.patch(
      `/api/llm/models/${encodeURIComponent(id)}`,
      { enabled },
    );
    return llmModelSchema.parse(data);
  },
  async testLlmModel(id: string) {
    requireBase();
    const { data } = await http.post(
      `/api/llm/models/${encodeURIComponent(id)}/test`,
    );
    return z
      .object({
        id: z.string(),
        provider: z.string(),
        modelId: z.string(),
        available: z.boolean(),
        validationStatus: z.string(),
      })
      .parse(data);
  },
  async activeLlmModel(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/active-model", { signal });
    return llmActiveModelSchema.parse(data);
  },
  async llmRoleConfigurations(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/role-configurations", {
      signal,
    });
    return llmRoleConfigurationsSchema.parse(data);
  },
  async llmRuntimeSettings(signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/admin/llm/settings", { signal });
    return llmRuntimeSettingsSchema.parse(data);
  },
  async updateLlmRuntimeSettings(settings: Record<string, string>) {
    requireBase();
    const { data } = await http.post("/api/admin/llm/settings", settings);
    return llmRuntimeSettingsSchema.parse(data);
  },
  async privacyConfiguration(tenantId?: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/admin/llm/privacy", {
      params: tenantId ? { tenantId } : {},
      signal,
    });
    return privacyConfigurationSchema.parse(data);
  },
  async privacyDiagnostics(tenantId?: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/admin/llm/privacy/diagnostics", {
      params: tenantId ? { tenantId } : {},
      signal,
    });
    return privacyDiagnosticsSchema.parse(data);
  },
  async createPrivacyPolicy(
    policy: Omit<PrivacyPolicy, "id"> & { id?: string },
    tenantId?: string,
  ) {
    requireBase();
    const { data } = await http.post("/api/admin/llm/privacy/policies", policy, {
      params: tenantId ? { tenantId } : {},
    });
    return privacyConfigurationSchema.parse(data);
  },
  async updatePrivacyPolicy(id: string, patch: Partial<PrivacyPolicy>, tenantId?: string) {
    requireBase();
    const { data } = await http.patch(
      `/api/admin/llm/privacy/policies/${encodeURIComponent(id)}`,
      patch,
      { params: tenantId ? { tenantId } : {} },
    );
    return privacyConfigurationSchema.parse(data);
  },
  async disablePrivacyPolicy(id: string, tenantId?: string) {
    requireBase();
    const { data } = await http.delete(
      `/api/admin/llm/privacy/policies/${encodeURIComponent(id)}`,
      { params: tenantId ? { tenantId } : {} },
    );
    return privacyConfigurationSchema.parse(data);
  },
  async updatePrivacyTerms(terms: string[], tenantId?: string) {
    requireBase();
    const { data } = await http.put(
      "/api/admin/llm/privacy/terms",
      { terms },
      { params: tenantId ? { tenantId } : {} },
    );
    return privacyConfigurationSchema.parse(data);
  },
  async privacyDocumentClassifications(
    page = 1,
    limit = 500,
    tenantId?: string,
    signal?: AbortSignal,
  ) {
    requireBase();
    const { data } = await http.get("/api/documents/admin/privacy-classifications", {
      params: { page, limit, ...(tenantId ? { tenantId } : {}) },
      signal,
    });
    return privacyDocumentClassificationsSchema.parse(data);
  },
  async setPrivacyDocumentClassification(
    documentId: string,
    classification: string,
    tenantId?: string,
  ) {
    requireBase();
    const { data } = await http.patch(
      `/api/documents/${encodeURIComponent(documentId)}/privacy-classification`,
      { classification, ...(tenantId ? { tenantId } : {}) },
    );
    return privacyDocumentClassificationSchema.parse(data);
  },
  async setLlmRoleConfiguration(
    role: "planner" | "answer",
    provider: string,
    modelId: string,
  ) {
    requireBase();
    const { data } = await http.put(
      `/api/llm/role-configurations/${role}`,
      { provider, modelId },
    );
    return llmRoleConfigurationsSchema.parse(data);
  },
  async setActiveLlmModel(provider: string, modelId: string) {
    requireBase();
    const { data } = await http.put("/api/llm/active-model", {
      provider,
      modelId,
    });
    const settings = z
      .object({
        settings: z.object({
          MASTRA_PROVIDER: z.string(),
          MASTRA_MODEL: z.string(),
          MASTRA_FALLBACK_MODEL: z.string().optional(),
          OLLAMA_THINK: z.string().optional(),
        }),
      })
      .parse(data).settings;
    return llmActiveModelSchema.parse({
      provider: settings.MASTRA_PROVIDER,
      modelId: settings.MASTRA_MODEL,
      fallbackModelId: settings.MASTRA_FALLBACK_MODEL || null,
      ollamaThink: settings.OLLAMA_THINK === "true",
    });
  },
  async llmUsageSummary(from: string, to: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/usage/summary", {
      params: { from, to, groupBy: "provider" },
      signal,
    });
    return llmUsageAnalyticsSchema.parse(data);
  },
  async llmUsageDaily(
    from: string,
    to: string,
    groupBy: "date" | "week" | "month",
    signal?: AbortSignal,
  ) {
    requireBase();
    const { data } = await http.get("/api/llm/usage/daily", {
      params: { from, to, groupBy },
      signal,
    });
    return llmUsageAnalyticsSchema.parse(data);
  },
  async llmUsageByModel(from: string, to: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/llm/usage/by-model", {
      params: { from, to },
      signal,
    });
    return llmUsageAnalyticsSchema.parse(data);
  },
  async llmUsageLogs(
    from: string,
    to: string,
    limit = 25,
    offset = 0,
    signal?: AbortSignal,
  ) {
    requireBase();
    const { data } = await http.get("/api/llm/usage/logs", {
      params: { from, to, limit, offset },
      signal,
    });
    return llmUsageLogsSchema.parse(data);
  },
  async health(signal?: AbortSignal): Promise<HealthResponse> {
    requireBase();
    const { data } = await http.get("/health", { signal });
    const parsed = healthResponseSchema.safeParse(data);
    if (!parsed.success)
      throw new ApiError(
        `Health response does not match the ${appConfig.name} API contract.`,
      );
    return parsed.data;
  },
  async search(
    query: string,
    signal?: AbortSignal,
    _recordHistory = false,
  ): Promise<SearchHit[]> {
    requireBase();
    const { data } = await http.post(
      "/api/documents/search",
      { query, limit: 8 },
      { signal },
    );
    const parsed = searchResponseSchema.safeParse(data);
    if (!parsed.success)
      throw new ApiError(
        `Search response does not match the ${appConfig.name} contract.`,
      );
    return parsed.data.hits.map(toSearchHit);
  },
  async conversations(cursor?: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get("/api/agent/conversations", {
      params: { limit: 50, ...(cursor ? { cursor } : {}) },
      signal,
    });
    const page = conversationPageSchema.safeParse(data);
    const rows = page.success
      ? page.data.conversations
      : Array.isArray(data)
        ? data
        : null;
    if (!rows)
      throw new ApiError(
        `Conversation list does not match the ${appConfig.name} API contract.`,
      );
    const now = new Date().toISOString();
    return {
      conversations: rows.map((row) => ({
        id: row.id,
        title:
          row.title?.trim() ||
          row.lastMessage?.content?.trim().slice(0, 50) ||
          "New conversation",
        createdAt: row.createdAt ?? row.updatedAt ?? now,
        updatedAt: row.updatedAt ?? row.createdAt ?? now,
        lastMessage: row.lastMessage ?? null,
        messages: row.messages ?? [],
      })),
      nextCursor: page.success ? (page.data.nextCursor ?? null) : null,
    };
  },
  selectConversation(id: string) {
    rememberConversation(id);
  },
  lastConversationId() {
    return savedConversationIds()[0] ?? "";
  },
  async createConversation(): Promise<Conversation> {
    requireBase();
    const { data } = await http.post("/api/agent/conversations", {});
    if (typeof data?.id !== "string")
      throw new ApiError(
        `Conversation response does not match ${appConfig.name} API contract.`,
      );
    rememberConversation(data.id);
    const now = data.createdAt ?? new Date().toISOString();
    return {
      id: data.id,
      title: "New conversation",
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
  },
  async conversation(
    id: string,
    signal?: AbortSignal,
    _cursor?: string,
  ): Promise<Conversation> {
    requireBase();
    const { data } = await http.get(
      `/api/agent/conversations/${encodeURIComponent(id)}`,
      { signal },
    );
    const parsed = conversationSchemaBackend.safeParse(data);
    if (!parsed.success)
      throw new ApiError(
        `Conversation response does not match ${appConfig.name} API contract: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`).join("; ")}`,
      );
    const messages = parsed.data.messages.map((m) => ({
      ...toMessage(
        m.id,
        m.role,
        m.content ?? "",
        m.evidenceReferences.length ? citationsFromEvidenceReferences(m.evidenceReferences) : m.citations,
        m.evidenceReferences,
      ),
      status: m.status,
      stage: m.stage ?? undefined,
      createdAt: m.createdAt ?? new Date().toISOString(),
    }));
    const now = new Date().toISOString();
    return {
      id: parsed.data.id,
      title:
        parsed.data.title?.trim() ||
        (messages.find((m) => m.role === "user")?.content.slice(0, 50) ??
          "New conversation"),
      createdAt: parsed.data.createdAt ?? now,
      updatedAt: parsed.data.updatedAt ?? parsed.data.createdAt ?? now,
      lastMessage: parsed.data.lastMessage ?? null,
      messages,
    };
  },
  async renameConversation(
    id: string,
    title: string,
  ): Promise<{ id: string; title: string }> {
    requireBase();
    const normalized = title.trim();
    if (!normalized || normalized.length > 120)
      throw new ApiError("Conversation titles must contain 1–120 characters.");
    const { data } = await http.patch(
      `/api/agent/conversations/${encodeURIComponent(id)}`,
      { title: normalized },
    );
    if (data?.id !== id || data?.title !== normalized)
      throw new ApiError(
        `Rename response does not match ${appConfig.name} API contract.`,
      );
    return { id, title: normalized };
  },
  async deleteConversation(
    id: string,
  ): Promise<{ id: string; deletedAt: string }> {
    requireBase();
    const { data } = await http.delete(
      `/api/agent/conversations/${encodeURIComponent(id)}`,
    );
    if (data?.id !== id || typeof data?.deletedAt !== "string")
      throw new ApiError(
        `Delete response does not match ${appConfig.name} API contract.`,
      );
    forgetConversation(id);
    return { id, deletedAt: data.deletedAt };
  },

  async askMessage(
    id: string,
    content: string,
    signal?: AbortSignal,
  ): Promise<AgentMessage> {
    requireBase();
    const { data } = await http.post(
      "/api/agent/ask",
      { message: content, conversationId: id },
      { signal },
    );
    const result = agentAnswerSchema.safeParse(data);
    if (!result.success)
      throw new ApiError(
        `Agent response does not match the ${appConfig.name} API contract.`,
      );
    const citations =
      result.data.citationValidation === "valid"
        ? result.data.sources.map((source) => ({
            source: source.filename,
            citationId: source.citationId,
            documentId: source.documentId,
            documentVersionId: source.documentVersionId,
            chunkId: source.chunkId,
            sourceRef: source.sourceRef,
            chunkIndex: source.chunkIndex,
            pageNumber: source.pageNumber,
            location: source.location,
            headingPath: source.headingPath,
            paragraphStart: source.paragraphStart,
            paragraphEnd: source.paragraphEnd,
            sheetName: source.sheetName,
            rowStart: source.rowStart,
            rowEnd: source.rowEnd,
            rowNumbers: source.rowNumbers,
            cellRange: source.cellRange,
            cellRefs: source.cellRefs,
            matchedCell: source.matchedCell,
          }))
        : [];
    return toMessage(
      crypto.randomUUID(),
      "assistant",
      result.data.answer,
      citations,
      result.data.evidenceReferences,
    );
  },
  async sendMessage(_id: string, _content: string): Promise<AgentMessage> {
    throw new ApiError("Use the Agent streaming endpoint.");
  },
  async streamMessage(
    id: string,
    content: string,
    onDelta: (text: string, verification?: string) => void,
    signal?: AbortSignal,
    onEvent?: (event: string, payload: Record<string, unknown>) => void,
  ): Promise<AgentMessage> {
    requireBase();
    const request = () => {
      const token = session.getAccessToken();
      return fetch(`${baseURL}/api/agent/stream`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ message: content, conversationId: id }),
        signal,
      });
    };
    let response = await request();
    if (response.status === 401 && (await refreshSession()))
      response = await request();
    if (!response.ok || !response.body)
      throw new ApiError(
        response.status === 401
          ? "Your session expired. Sign in again."
          : `Agent stream failed (${response.status}).`,
        response.status,
      );
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let final: unknown;
    const dispatch = (frame: string) => {
      let event = "message";
      const data: string[] = [];
      for (const rawLine of frame.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:"))
          data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!data.length) return;
      let payload: unknown;
      try {
        payload = JSON.parse(data.join("\n"));
      } catch {
        throw new ApiError("Agent stream returned invalid event data.");
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        throw new ApiError("Agent stream returned an invalid event payload.");
      const eventPayload = payload as Record<string, unknown>;
      onEvent?.(event, eventPayload);
      if (event === "text-reset") onDelta("", "reset");
      if (event === "text-delta" && typeof eventPayload.text === "string")
        onDelta(
          eventPayload.text,
          typeof eventPayload.verification === "string"
            ? eventPayload.verification
            : undefined,
        );
      if (
        event === "error" &&
        (eventPayload.recoverable !== true ||
          (typeof eventPayload.code === "string" && providerFailureCodes.has(eventPayload.code)))
      ) {
        const code =
          typeof eventPayload.code === "string"
            ? eventPayload.code
            : "AGENT_REQUEST_FAILED";
        throw new ApiError(
          typeof eventPayload.message === "string"
            ? eventPayload.message
            : `Agent request failed (${code})`,
          undefined,
          code,
        );
      }
      if (event === "done") final = eventPayload;
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) dispatch(frame);
        if (done) break;
      }
      if (buffer.trim()) dispatch(buffer);
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
    const result = agentAnswerSchema.safeParse(final);
    if (!result.success)
      throw new ApiError("Agent stream ended without a valid final answer.");
    const citations =
      result.data.citationValidation === "valid"
        ? result.data.sources.map((source) => ({
            source: source.filename,
            citationId: source.citationId,
            documentId: source.documentId,
            documentVersionId: source.documentVersionId,
            chunkId: source.chunkId,
            sourceRef: source.sourceRef,
            chunkIndex: source.chunkIndex,
            pageNumber: source.pageNumber,
            location: source.location,
            headingPath: source.headingPath,
            paragraphStart: source.paragraphStart,
            paragraphEnd: source.paragraphEnd,
            sheetName: source.sheetName,
            rowStart: source.rowStart,
            rowEnd: source.rowEnd,
            rowNumbers: source.rowNumbers,
            cellRange: source.cellRange,
            cellRefs: source.cellRefs,
            matchedCell: source.matchedCell,
          }))
        : [];
    return toMessage(
      crypto.randomUUID(),
      "assistant",
      result.data.answer,
      citations,
      result.data.evidenceReferences,
    );
  },
  async cancelAgentRun(
    runId: string,
  ): Promise<{ status: AgentRunCancelStatus; httpStatus: number }> {
    requireBase();
    if (!runId.trim())
      throw new ApiError(
        "Cannot cancel an Agent run before the backend provides its run ID.",
      );
    const request = () => {
      const token = session.getAccessToken();
      return fetch(
        `${baseURL}/api/agent/runs/${encodeURIComponent(runId)}/cancel`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            Accept: "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
      );
    };
    let response = await request();
    if (response.status === 401 && (await refreshSession()))
      response = await request();
    if (response.status === 401)
      return { status: "unauthorized", httpStatus: 401 };
    if (response.status === 404)
      return { status: "not-found", httpStatus: 404 };
    let body: Record<string, unknown> = {};
    try {
      const value = await response.json();
      if (value && typeof value === "object" && !Array.isArray(value))
        body = value as Record<string, unknown>;
    } catch {}
    const raw =
      typeof body.status === "string" ? body.status.toLowerCase() : "";
    const statuses: AgentRunCancelStatus[] = [
      "cancelling",
      "cancelled",
      "finishing",
      "completed",
      "already-terminal",
    ];
    const status = statuses.includes(raw as AgentRunCancelStatus)
      ? (raw as AgentRunCancelStatus)
      : "unknown";
    return { status, httpStatus: response.status };
  },
  async documents(
    page = 1,
    signal?: AbortSignal,
    filters: { search?: string; status?: string; fileType?: string } = {},
  ) {
    requireBase();
    const { data } = await http.get("/api/documents", {
      params: {
        page,
        limit: 20,
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.fileType ? { fileType: filters.fileType } : {}),
      },
      signal,
    });
    const parsed = documentListSchema.safeParse(data);
    if (!parsed.success)
      throw new ApiError(
        `Document list does not match ${appConfig.name} API contract.`,
      );
    return {
      documents: parsed.data.documents.map((d) => ({
        id: d.id,
        jobId: d.jobId,
        fileName: d.filename,
        sizeBytes: d.fileSize,
        uploadedAt: d.createdAt,
        uploadedBy: "",
        status: d.status,
        active: d.status === "ready",
        downloadAvailable: d.downloadAvailable ?? false,
      })),
      meta: parsed.data.meta,
    };
  },
  async document(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<SitePilotDocument> {
    requireBase();
    const { data } = await http.get(
      `/api/documents/${encodeURIComponent(documentId)}`,
      { signal },
    );
    const d = documentSummarySchema.parse(data);
    return {
      id: d.id,
      jobId: d.jobId,
      fileName: d.filename,
      sizeBytes: d.fileSize,
      uploadedAt: d.createdAt,
      uploadedBy: "",
      status: d.status,
      active: d.status === "ready",
      downloadAvailable: d.downloadAvailable ?? false,
    };
  },
  async downloadDocument(documentId: string, versionId?: string): Promise<Blob> {
    requireBase();
    try {
      const { data } = await http.get<Blob>(
        `/api/documents/${encodeURIComponent(documentId)}/content`,
        {
          params: { download: "true", ...(versionId ? { versionId } : {}) },
          responseType: "blob",
        },
      );
      return data;
    } catch (error) {
      throw normalizeApiError(error);
    }
  },
  async documentVersions(
    documentId: string,
    page = 1,
    limit = 20,
    signal?: AbortSignal,
  ) {
    requireBase();
    const { data } = await http.get(
      `/api/documents/${encodeURIComponent(documentId)}/versions`,
      { params: { page, limit }, signal },
    );
    return documentVersionsResponseSchema.parse(data);
  },
  async documentVersion(
    documentId: string,
    versionId: string,
    signal?: AbortSignal,
  ): Promise<DocumentVersion> {
    requireBase();
    const { data } = await http.get(
      `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}`,
      { signal },
    );
    return documentVersionSchema.parse(data);
  },
  async uploadDocumentVersion(
    documentId: string,
    file: File,
    reason?: string,
    onProgress?: (percent: number | null) => void,
    signal?: AbortSignal,
  ): Promise<CreatedJob> {
    requireBase();
    const form = new FormData();
    form.append("file", file, file.name);
    if (reason?.trim()) form.append("reason", reason.trim());
    try {
      const response = await http.post(
        `/api/documents/${encodeURIComponent(documentId)}/versions`,
        form,
        {
          signal,
          onUploadProgress: (event: AxiosProgressEvent) =>
            onProgress?.(
              event.total
                ? Math.min(99, Math.round((event.loaded / event.total) * 100))
                : null,
            ),
        },
      );
      if (response.status !== 202)
        throw new ApiError(
          `Version upload was not accepted (HTTP ${response.status}).`,
          response.status,
        );
      return parseCreated(response.data);
    } catch (error) {
      throw normalizeApiError(error);
    }
  },
  async restoreDocumentVersion(documentId: string, versionId: string) {
    requireBase();
    const { data } = await http.post(
      `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/restore`,
    );
    return documentActionResponseSchema.parse(data);
  },
  async reindexDocumentVersion(documentId: string, versionId: string) {
    requireBase();
    const { data } = await http.post(
      `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/reindex`,
    );
    return documentActionResponseSchema.parse(data);
  },
  async cancelDocumentVersionJob(documentId: string, versionId: string) {
    requireBase();
    const { data } = await http.post(
      `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/cancel`,
    );
    return documentActionResponseSchema.parse(data);
  },
  async removeDocument(documentId: string) {
    requireBase();
    const { data } = await http.delete(
      `/api/documents/${encodeURIComponent(documentId)}`,
    );
    return documentRemovalResponseSchema.parse(data);
  },

  async upload(
    file: File,
    onProgress: (percent: number | null) => void,
    signal?: AbortSignal,
  ): Promise<CreatedJob> {
    requireBase();
    const form = new FormData();
    form.append("file", file, file.name);
    try {
      const response = await http.post("/api/documents/upload", form, {
        signal,
        onUploadProgress: (e: AxiosProgressEvent) =>
          onProgress(
            e.total
              ? Math.min(99, Math.round((e.loaded / e.total) * 100))
              : null,
          ),
      });
      if (response.status !== 202)
        throw new ApiError(
          `Upload was not accepted (HTTP ${response.status}).`,
          response.status,
        );
      return parseCreated(response.data);
    } catch (e) {
      throw normalizeApiError(e);
    }
  },
  async uploadBatch(
    files: File[],
    onProgress: (file: File, percent: number | null) => void,
    signal?: AbortSignal,
  ) {
    requireBase();
    const form = new FormData();
    files.forEach((file) => form.append("files", file, file.name));
    const { data } = await http.post("/api/documents/upload-batch", form, {
      signal,
      onUploadProgress: (e: AxiosProgressEvent) => {
        const percent = e.total
          ? Math.min(100, Math.round((e.loaded / e.total) * 100))
          : null;
        files.forEach((file) => onProgress(file, percent));
      },
    });
    return data as {
      accepted: {
        document: z.infer<typeof documentSummarySchema>;
        duplicate: boolean;
      }[];
      rejected: { filename: string; code: string }[];
    };
  },
  async job(jobId: string, signal?: AbortSignal) {
    requireBase();
    const { data } = await http.get(`/api/jobs/${encodeURIComponent(jobId)}`, {
      signal,
    });
    return parseJob(data);
  },
  async cancelJob(jobId: string) {
    const { data } = await http.post(
      `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
    );
    return parseJob(data);
  },
  parseJob,
  parseCreatedJob: parseCreated,
  parseSearch: (value: unknown) =>
    searchResponseSchema.parse(value).hits.map(toSearchHit),
  async tenantMembers(signal?: AbortSignal): Promise<TenantMember[]> {
    requireBase();
    const { data } = await http.get("/api/auth/members", { signal });
    if (!Array.isArray(data))
      throw new ApiError(
        `Member list does not match the ${appConfig.name} API contract.`,
      );
    return data.map((member: unknown) => tenantMemberSchema.parse(member));
  },
  async addTenantMember(email: string, role: AssignableTenantRole = "MEMBER") {
    requireBase();
    const validatedRole = assignableTenantRoleSchema.parse(role);
    const { data } = await http.post("/api/auth/members", {
      email: email.trim(),
      role: validatedRole,
    });
    return addTenantMemberResponseSchema.parse(data);
  },
  async changeTenantMemberRole(userId: string, role: AssignableTenantRole) {
    requireBase();
    const validatedRole = assignableTenantRoleSchema.parse(role);
    const { data } = await http.patch(
      `/api/auth/members/${encodeURIComponent(userId)}/role`,
      { role: validatedRole },
    );
    return changeTenantMemberRoleResponseSchema.parse(data);
  },
  async adminWorkers<T = unknown>(
    path: string,
    params?: Record<string, string | number>,
    signal?: AbortSignal,
  ): Promise<T> {
    requireBase();
    const { data } = await http.get<T>(`/api/admin/workers/${path}`, {
      params,
      signal,
    });
    return data;
  },
};
const conversationSchemaBackend = z.object({
  id: z.string(),
  title: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  lastMessage: z
    .object({
      id: z.string().optional(),
      role: z.enum(["user", "assistant"]).optional(),
      content: z.string().nullable().optional(),
      status: z
        .enum(["processing", "completed", "interrupted", "failed", "complete"])
        .default("completed"),
      stage: z.string().nullable().optional(),
    })
    .passthrough()
    .nullable()
    .optional(),
  messages: z
    .array(
      z.object({
        id: z.string(),
        role: z.enum(["user", "assistant"]),
        content: z.string().nullable().optional(),
        status: z
          .enum([
            "processing",
            "completed",
            "interrupted",
            "failed",
            "complete",
          ])
          .default("completed"),
        stage: z.string().nullable().optional(),
        citations: z
          .array(
            z.object({
              source: z.string(),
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
          )
          .default([]),
        evidenceReferences: z.array(evidenceReferenceSchema).default([]),
        createdAt: z.string().optional(),
        conversationId: z.string().optional(),
      }),
    )
    .default([]),
});
export const agentService: AgentService = {
  searchDocuments: (query, signal) => api.search(query, signal),
};
export function apiUrl(path: string) {
  return `${baseURL}${path}`;
}
