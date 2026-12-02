import { afterEach, describe, expect, it, vi } from "vitest";
import axios, { AxiosError, AxiosHeaders } from "axios";
import { ApiError, api, http } from "../client";
import { normalizeApiError } from "../errors";
import { session } from "../../auth/session";
import { APP_DOCUMENT_STATUS, APP_DOCUMENT_VERSION_STATUS } from "../../../features/documents/documents.constants";

const originalAdapter = http.defaults.adapter;
const originalGlobalAdapter = axios.defaults.adapter;
const id = "3c9ff88b-5188-4059-b14d-8f2f2714ea77";
const now = "2026-11-01T10:00:00.000Z";
function doc() {
  return {
    id,
    filename: "evidence.md",
    fileType: "md",
    status: "queued",
    stage: "queued",
    progress: null,
    jobId: id,
    retryCount: 0,
    failureCode: null,
    fileSize: 12,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    downloadAvailable: true,
  };
}
function snapshot(status = "processing") {
  return {
    jobId: id,
    documentId: id,
    status,
    stage: "embedding",
    progress: 35,
    progressDetails: {
      stage: "embedding",
      status: "processing",
      stagePercent: null,
      overallPercent: 35,
      completedUnits: 7,
      totalUnits: 20,
      unit: "chunks",
      attempt: 1,
      retryCount: 0,
      startedAt: now,
      finishedAt: null,
      elapsedMs: 100,
      etaMs: null,
      stages: [],
    },
    queue: {
      state: "active",
      consistency: "consistent",
      attemptsMade: 0,
      attemptsMax: 3,
    },
    retryCount: 0,
    failureCode: null,
    fileSize: 12,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}
afterEach(() => {
  http.defaults.adapter = originalAdapter;
  axios.defaults.adapter = originalGlobalAdapter;
  session.clear();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
describe("SitePilot backend API contract", () => {
  it("reads safe owner-only credential encryption readiness", async () => {
    let url = "";
    http.defaults.adapter = async (config) => {
      url = String(config.url);
      return { data: { available: false }, status: 200, statusText: "OK", headers: {}, config };
    };
    expect(await api.customToolCredentialEncryptionStatus()).toEqual({ available: false });
    expect(url).toBe("/api/agent/custom-tools/connections/encryption-status");
  });
  it("uses the same profile-scoped approval routes for any authenticated tenant user", async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const approval = {
      id: "approval-1", hostname: "stagingatomic.example.com", port: 443, addresses: ["172.22.3.203"],
      status: "PENDING", requestedBy: id, requestedAt: now, approvedBy: null, approvedAt: null,
      reviewedBy: null, reviewedAt: null, revokedBy: null, revokedAt: null, expiresAt: null,
    };
    http.defaults.adapter = async (config) => {
      requests.push({ method: String(config.method).toUpperCase(), url: String(config.url) });
      const data = String(config.url).endsWith("/capabilities")
      ? { canManageProfiles: true, canApproveDestinations: true }
        : approval;
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    expect(await api.customToolConnectionCapabilities()).toEqual({ canManageProfiles: true, canApproveDestinations: true });
    expect(await api.requestPrivateDestinationApproval("atomic/staging")).toMatchObject({ status: "PENDING", port: 443 });
    expect(await api.decidePrivateDestinationApproval("atomic/staging", "approve")).toMatchObject({ status: "PENDING" });
    expect(requests).toEqual([
      { method: "GET", url: "/api/agent/custom-tools/connections/capabilities" },
      { method: "POST", url: "/api/agent/custom-tools/connections/atomic%2Fstaging/destination-approval/request" },
      { method: "POST", url: "/api/agent/custom-tools/connections/atomic%2Fstaging/destination-approval/approve" },
    ]);
  });
  it("uses documented profile and per-user Atomic connection routes", async () => {
    const requests: Array<{ method: string; url: string; body?: unknown }> = [];
    const profile = {
      id: "atomic_main",
      displayName: "Atomic",
      baseUrl: "https://atomic.example.com/",
      allowLocalHttp: false,
      privateNetworkAccess: false,
      privateDestinationAddresses: [],
      destinationApproval: null,
      tokenUrl: null,
      clientId: null,
      host: "atomic.example.com",
      trustedInternal: false,
      authStrategy: "ATOMIC_COOKIE_REFRESH",
      enabled: true,
      authenticationCapabilities: {
        atomicPerUserLogin: true,
        oauth2Refresh: false,
      },
      createdAt: now,
      updatedAt: now,
    };
    const status = {
      connected: true,
      authStatus: "ACTIVE",
      tokenExpiresAt: now,
      lastRefreshedAt: now,
    };
    http.defaults.adapter = async (config) => {
      requests.push({
        method: String(config.method).toUpperCase(),
        url: String(config.url),
        body: config.data ? JSON.parse(String(config.data)) : undefined,
      });
      return {
        data: String(config.url).endsWith("/connect/atomic")
          ? status
          : String(config.url).endsWith("/connections/available")
            ? [{ id: profile.id, displayName: profile.displayName, authenticationCapabilities: profile.authenticationCapabilities }]
            : profile,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    await api.createCustomToolConnection({
      id: profile.id,
      displayName: profile.displayName,
      baseUrl: profile.baseUrl,
      allowLocalHttp: false,
      privateNetworkAccess: false,
      authStrategy: "ATOMIC_COOKIE_REFRESH",
    });
    expect(await api.availableUserConnections()).toHaveLength(1);
    await api.connectAtomic(profile.id, "user@example.com", "one-time-password");
    expect(requests).toEqual([
      {
        method: "POST",
        url: "/api/agent/custom-tools/connections",
        body: {
          id: profile.id,
          displayName: profile.displayName,
          baseUrl: profile.baseUrl,
          allowLocalHttp: false,
          privateNetworkAccess: false,
          authStrategy: "ATOMIC_COOKIE_REFRESH",
        },
      },
      {
        method: "GET",
        url: "/api/agent/custom-tools/connections/available",
      },
      {
        method: "POST",
        url: `/api/agent/custom-tools/connections/${profile.id}/connect/atomic`,
        body: { email: "user@example.com", password: "one-time-password" },
      },
    ]);
  });
  it("sends documented conversation cursors and document list filters", async () => {
    const requests: Array<{ url: string; params: unknown }> = [];
    http.defaults.adapter = async (config) => {
      requests.push({ url: String(config.url), params: config.params });
      const data = String(config.url).endsWith("/conversations")
        ? {
            conversations: [],
            hasMore: false,
            nextCursor: null,
            meta: {
              limit: 50,
              count: 0,
              hasMore: false,
              nextCursor: null,
              direction: "older",
            },
          }
        : {
            documents: [doc()],
            meta: {
              page: 2,
              limit: 20,
              count: 1,
              total: 21,
              totalPages: 2,
              hasNextPage: false,
              hasPreviousPage: true,
              filters: { search: "budget", status: APP_DOCUMENT_STATUS.READY, fileType: "pdf" },
            },
          };
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    await api.conversations(id);
    await api.documents(2, undefined, {
      search: "budget",
      status: APP_DOCUMENT_STATUS.READY,
      fileType: "pdf",
    });
    expect(requests).toEqual([
      { url: "/api/agent/conversations", params: { limit: 50, cursor: id } },
      {
        url: "/api/documents",
        params: {
          page: 2,
          limit: 20,
          search: "budget",
          status: APP_DOCUMENT_STATUS.READY,
          fileType: "pdf",
        },
      },
    ]);
  });
  it("uses the documented cloud credential routes and status-only responses", async () => {
    const requests: Array<{ method: string; url: string; body?: unknown }> = [];
    http.defaults.adapter = async (config) => {
      requests.push({
        method: String(config.method),
        url: String(config.url),
        body: config.data,
      });
      const data = String(config.url).endsWith("/test")
        ? {
            provider: "openai",
            configured: true,
            reachable: true,
            authenticated: true,
            statusCode: 200,
          }
        : { provider: "openai", configured: true, source: "database" };
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    await expect(
      api.saveLlmCredential("openai", "mock-secret-value"),
    ).resolves.toEqual({
      provider: "openai",
      configured: true,
      source: "database",
    });
    await expect(api.testLlmProvider("openai")).resolves.toMatchObject({
      authenticated: true,
    });
    await expect(api.revokeLlmCredential("openai")).resolves.toMatchObject({
      configured: true,
      source: "database",
    });
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "put /api/llm/providers/openai/credential",
      "post /api/llm/providers/openai/test",
      "delete /api/llm/providers/openai/credential",
    ]);
    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      apiKey: "mock-secret-value",
    });
    expect(JSON.stringify(requests.slice(1))).not.toContain(
      "mock-secret-value",
    );
  });
  it("uses the runtime LLM and tenant usage routes with the backend response shapes", async () => {
    const requests: Array<{ method: string; url: string; body?: unknown }> = [];
    const model = {
      id: "model-1",
      provider: "ollama",
      modelId: "qwen3:8b",
      displayName: "qwen3:8b",
      compatible: true,
      enabled: true,
      source: "ollama",
      available: true,
      local: true,
      validationStatus: "available",
    };
    const bucket = {
      period: "2026-11-14",
      provider: "ollama",
      modelId: null,
      invocations: 1,
      inputTokens: 0,
      outputTokens: 12,
      totalTokens: 12,
      missingUsageCount: 0,
      failedInvocations: 0,
    };
    const analytics = {
      timezone: "Europe/Istanbul",
      from: now,
      to: now,
      groupBy: "provider",
      data: [bucket],
    };
    const roleConfigurations = {
      planner: { provider: "ollama", modelId: "qwen3:8b", source: "role" },
      answer: { provider: "google", modelId: "gemini-test", source: "shared" },
    };
    http.defaults.adapter = async (config) => {
      const method = String(config.method);
      const url = String(config.url);
      requests.push({ method, url, body: config.data });
      const data = url.endsWith("/role-configurations")
        ? roleConfigurations
        : url.endsWith("/role-configurations/planner")
          ? roleConfigurations
          : url.endsWith("/providers")
        ? [
            {
              id: "ollama",
              configured: true,
              baseUrl: "http://127.0.0.1:11434",
            },
          ]
        : url.endsWith("/models") || url.endsWith("/models/sync")
          ? [model]
          : url.endsWith("/active-model") && method === "get"
            ? {
                provider: "ollama",
                modelId: "qwen3:8b",
                fallbackModelId: null,
                ollamaThink: false,
              }
            : url.endsWith("/active-model")
              ? {
                  settings: {
                    MASTRA_PROVIDER: "ollama",
                    MASTRA_MODEL: "qwen3:8b",
                    MASTRA_FALLBACK_MODEL: "",
                    OLLAMA_THINK: "false",
                  },
                  secrets: {},
                }
              : url.endsWith("/usage/logs")
                ? { data: [], total: 0, limit: 25, offset: 0 }
                : url.endsWith("/usage/by-model")
                  ? {
                      ...analytics,
                      groupBy: "model",
                      data: [{ ...bucket, modelId: "qwen3:8b" }],
                    }
                  : url.endsWith("/usage/daily")
                    ? { ...analytics, groupBy: "date" }
                    : analytics;
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    await expect(api.llmProviders()).resolves.toMatchObject([
      { id: "ollama", configured: true },
    ]);
    await expect(api.llmModels()).resolves.toMatchObject([model]);
    await expect(api.syncLlmModels()).resolves.toMatchObject([model]);
    await expect(api.activeLlmModel()).resolves.toMatchObject({
      provider: "ollama",
      modelId: "qwen3:8b",
    });
    await expect(
      api.setActiveLlmModel("ollama", "qwen3:8b"),
    ).resolves.toMatchObject({ provider: "ollama", modelId: "qwen3:8b" });
    await expect(api.llmRoleConfigurations()).resolves.toEqual(
      roleConfigurations,
    );
    await expect(
      api.setLlmRoleConfiguration("planner", "ollama", "qwen3:8b"),
    ).resolves.toEqual(roleConfigurations);
    await expect(api.llmUsageSummary(now, now)).resolves.toMatchObject({
      timezone: "Europe/Istanbul",
      data: [bucket],
    });
    await expect(api.llmUsageDaily(now, now, "date")).resolves.toMatchObject({
      groupBy: "date",
    });
    await expect(api.llmUsageByModel(now, now)).resolves.toMatchObject({
      groupBy: "model",
    });
    await expect(api.llmUsageLogs(now, now)).resolves.toMatchObject({
      data: [],
      total: 0,
    });
    expect(
      requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      "get /api/llm/providers",
      "get /api/llm/models",
      "post /api/llm/models/sync",
      "get /api/llm/active-model",
      "put /api/llm/active-model",
      "get /api/llm/role-configurations",
      "put /api/llm/role-configurations/planner",
      "get /api/llm/usage/summary",
      "get /api/llm/usage/daily",
      "get /api/llm/usage/by-model",
      "get /api/llm/usage/logs",
    ]);
    expect(JSON.parse(String(requests.find(({ url }) =>
      url.endsWith("/role-configurations/planner"),
    )?.body))).toEqual({ provider: "ollama", modelId: "qwen3:8b" });
  });
  it("parses the actual health controller response instead of inventing a status field", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        ok: true,
        service: "sitepilot-mastra",
        prototype: true,
        database: "prisma",
        retrieval: "typegraph",
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    await expect(api.health()).resolves.toEqual({
      ok: true,
      service: "sitepilot-mastra",
      prototype: true,
      database: "prisma",
      retrieval: "typegraph",
    });
  });
  it("adds the memory bearer token and posts search with verified citations", async () => {
    let auth = "";
    let body: unknown;
    http.defaults.adapter = async (config) => {
      auth = String(config.headers.Authorization);
      body = config.data;
      return {
        data: {
          query: "known",
          hits: [
            {
              content: "A known synthetic value",
              score: 0.9,
              sourceRef: "ref-1",
              citation: {
                documentId: id,
                filename: "evidence.md",
                bucketId: "tenant",
                chunkIndex: 0,
                chunkCount: 1,
                location: "line 3",
                documentVersionId: "version-1",
              },
            },
          ],
          timing: { embeddingMs: 2, retrievalMs: 3, searchMs: 5 },
        },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    session.setAccessToken("short-token");
    const hits = await api.search("known");
    expect(auth).toBe("Bearer short-token");
    expect(JSON.parse(String(body))).toEqual({ query: "known", limit: 8 });
    expect(hits[0]?.citation.source).toBe("evidence.md");
    expect(hits[0]?.sourceRef).toBe("ref-1");
    expect(hits[0]?.citation.documentVersionId).toBe("version-1");
    expect(hits[0]?.citation.location).toBe("line 3");
  });
  it("uses multipart field file, prefers version job ID and status, and separates transfer progress", async () => {
    let field: unknown;
    const versionJobId = "version-job-id";
    http.defaults.adapter = async (config) => {
      field = (config.data as FormData).get("file");
      (config.onUploadProgress as ((e: unknown) => void) | undefined)?.({
        loaded: 5,
        total: 10,
        progress: 0.5,
        bytes: 5,
        rate: 5,
        estimated: 1,
        upload: true,
        download: false,
        event: {},
      });
      return {
        data: {
          document: { ...doc(), status: "processing" },
          version: { jobId: versionJobId, status: "queued" },
          duplicate: false,
        },
        status: 202,
        statusText: "Accepted",
        headers: {},
        config,
      };
    };
    let progress: number | null = null;
    const result = await api.upload(
      new File(["x"], "evidence.md", { type: "text/markdown" }),
      (p) => (progress = p),
    );
    expect((field as File).name).toBe("evidence.md");
    expect(progress).toBe(50);
    expect(result.jobId).toBe(versionJobId);
    expect(result.status).toBe("queued");
    expect(result.document.status).toBe("queued");
    expect(result.progress.percent).toBeNull();
  });
  it("surfaces the actionable backend upload error on HTTP 500", async () => {
    http.defaults.adapter = async (config) => {
      throw new AxiosError(
        "request failed",
        "ERR_BAD_RESPONSE",
        config,
        undefined,
        {
          data: { code: "P2022" },
          status: 500,
          statusText: "Internal Server Error",
          headers: new AxiosHeaders(),
          config,
        },
      );
    };
    await expect(
      api.upload(
        new File(["x"], "evidence.md", { type: "text/markdown" }),
        () => {},
      ),
    ).rejects.toMatchObject({
      status: 500,
      code: "P2022",
      message: expect.stringContaining("202611070002_document_versions"),
    });
  });
  it("decodes the real job snapshot without fabricating ETA", async () => {
    http.defaults.adapter = async (config) => ({
      data: snapshot(),
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const job = await api.job(id);
    expect(job.stage).toBe("embedding");
    expect(job.progressDetails?.etaMs).toBeNull();
    expect(job.progress.percent).toBe(35);
  });
  it("rejects malformed search responses and attempts one cookie refresh after 401", async () => {
    http.defaults.adapter = async (config) => ({
      data: { query: "q", hits: [{ content: "unverified" }], timing: {} },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    await expect(api.search("q")).rejects.toBeInstanceOf(ApiError);
    session.setAccessToken("expired");
    let refreshed = false;
    http.defaults.adapter = async (config) => {
      throw new AxiosError(
        "unauthorized",
        "ERR_BAD_REQUEST",
        config,
        undefined,
        {
          data: { error: "TOKEN_EXPIRED" },
          status: 401,
          statusText: "Unauthorized",
          headers: {},
          config,
        },
      );
    };
    axios.defaults.adapter = async (config) => {
      if (String(config.url).endsWith("/api/auth/refresh")) refreshed = true;
      throw new AxiosError(
        "unauthorized",
        "ERR_BAD_REQUEST",
        config,
        undefined,
        {
          data: { error: "NO_REFRESH" },
          status: 401,
          statusText: "Unauthorized",
          headers: {},
          config,
        },
      );
    };
    await expect(api.search("x")).rejects.toMatchObject({ status: 401 });
    expect(refreshed).toBe(true);
    expect(session.getAccessToken()).toBeNull();
  });
  it("parses the paginated document catalog envelope and adapts its rows for the UI", async () => {
    let params: unknown;
    http.defaults.adapter = async (config) => {
      params = config.params;
      return {
        data: {
          documents: [doc()],
          meta: {
            page: 2,
            limit: 20,
            count: 1,
            total: 21,
            totalPages: 2,
            hasNextPage: false,
            hasPreviousPage: true,
            filters: { search: "", status: null, fileType: null },
          },
        },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    const result = await api.documents(2);
    expect(params).toEqual({ page: 2, limit: 20 });
    expect(result).toMatchObject({
      documents: [
        { fileName: "evidence.md", status: "queued", downloadAvailable: true },
      ],
      meta: { page: 2, total: 21, totalPages: 2, hasPreviousPage: true },
    });
  });
  it("uses the documented document detail, version, restore, reindex, cancel and delete routes", async () => {
    const version = {
      id: "version-1",
      documentId: id,
      tenantId: "tenant-1",
      versionNumber: 1,
      filename: "evidence.md",
      checksum: "hash",
      fileSize: 12,
      mimeType: "text/markdown",
      uploadedAt: now,
      uploadedBy: null,
      status: APP_DOCUMENT_VERSION_STATUS.READY,
      indexedChunkCount: 3,
      chunkingStrategy: "markdown",
      chunkerVersion: "1",
      embeddingModel: "test",
      embeddingDimensions: 3,
      jobId: "job-1",
      cancelRequested: false,
      publishRequested: false,
      replacementReason: null,
      indexGeneration: 1,
      activeIndexGeneration: 1,
      createdAt: now,
      updatedAt: now,
    };
    const requests: string[] = [];
    http.defaults.adapter = async (config) => {
      requests.push(`${config.method} ${config.url}`);
      const url = String(config.url);
      const data = url.endsWith("/versions")
        ? {
            documentId: id,
            activeVersionId: version.id,
            page: 1,
            limit: 20,
            total: 1,
            versions: [version],
          }
        : url.endsWith("/versions/version-1")
          ? { ...version, active: true }
          : url.endsWith("/restore")
            ? {
                documentId: id,
                activeVersionId: version.id,
                versionNumber: 1,
                status: "restored",
              }
            : url.endsWith("/reindex")
              ? {
                  documentId: id,
                  versionId: version.id,
                  jobId: "job-2",
                  indexGeneration: 2,
                  status: "queued",
                }
              : url.endsWith("/cancel")
                ? {
                    documentId: id,
                    versionId: version.id,
                    status: "cancelling",
                  }
                : url === `/api/documents/${id}` && config.method === "delete"
                  ? { id, status: "deleted" }
                  : doc();
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    expect((await api.document(id)).fileName).toBe("evidence.md");
    expect((await api.documentVersions(id)).versions[0]).toMatchObject({
      versionNumber: 1,
      status: APP_DOCUMENT_VERSION_STATUS.READY,
    });
    expect((await api.documentVersion(id, version.id)).active).toBe(true);
    expect((await api.restoreDocumentVersion(id, version.id)).status).toBe(
      "restored",
    );
    expect((await api.reindexDocumentVersion(id, version.id)).jobId).toBe(
      "job-2",
    );
    expect((await api.cancelDocumentVersionJob(id, version.id)).status).toBe(
      "cancelling",
    );
    expect((await api.removeDocument(id)).status).toBe("deleted");
    expect(requests).toEqual([
      `get /api/documents/${id}`,
      `get /api/documents/${id}/versions`,
      `get /api/documents/${id}/versions/${version.id}`,
      `post /api/documents/${id}/versions/${version.id}/restore`,
      `post /api/documents/${id}/versions/${version.id}/reindex`,
      `post /api/documents/${id}/versions/${version.id}/cancel`,
      `delete /api/documents/${id}`,
    ]);
  });
  it("downloads a document through the authenticated content route", async () => {
    const content = new Blob(["original bytes"], { type: "application/pdf" });
    let request: { url?: string; params?: unknown; responseType?: string } = {};
    http.defaults.adapter = async (config) => {
      request = config;
      return {
        data: content,
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/pdf" },
        config,
      };
    };
    expect(await api.downloadDocument(id)).toBe(content);
    expect(request).toMatchObject({
      url: `/api/documents/${id}/content`,
      params: { download: "true" },
      responseType: "blob",
    });
  });
  it("posts a replacement version as multipart file and reason", async () => {
    let field: unknown;
    let reason = "";
    http.defaults.adapter = async (config) => {
      const form = config.data as FormData;
      field = form.get("file");
      reason = String(form.get("reason"));
      return {
        data: {
          document: doc(),
          duplicate: false,
          version: {
            id: "version-2",
            versionNumber: 2,
            jobId: "job-version-2",
            status: "queued",
          },
        },
        status: 202,
        statusText: "Accepted",
        headers: {},
        config,
      };
    };
    const result = await api.uploadDocumentVersion(
      id,
      new File(["new"], "evidence.md", { type: "text/markdown" }),
      "replace outdated data",
    );
    expect((field as File).name).toBe("evidence.md");
    expect(reason).toBe("replace outdated data");
    expect(result.jobId).toBe("job-version-2");
  });
  it("keeps the missing document-version migration error actionable", () => {
    const error = new AxiosError(
      "database failure",
      "ERR_BAD_RESPONSE",
      undefined,
      undefined,
      {
        data: { code: "P2022" },
        status: 500,
        statusText: "Internal Server Error",
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
      },
    );
    const normalized = normalizeApiError(error);
    expect(normalized.status).toBe(500);
    expect(normalized.code).toBe("P2022");
    expect(normalized.message).toContain("202611070002_document_versions");
  });
  it("shows a useful backend message for an upload server error", () => {
    const error = new AxiosError(
      "request failed",
      "ERR_BAD_RESPONSE",
      undefined,
      undefined,
      {
        data: { message: "Document storage is temporarily unavailable." },
        status: 500,
        statusText: "Internal Server Error",
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
      },
    );
    expect(normalizeApiError(error).message).toBe(
      "Document storage is temporarily unavailable.",
    );
  });
  it("loads persisted conversation shape from its tenant-authorized detail route", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        createdAt: now,
        updatedAt: now,
        messages: [
          {
            id: "m1",
            role: "assistant",
            content: "verified reply",
            createdAt: now,
            conversationId: id,
          },
        ],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const result = await api.conversation(id);
    expect(result.messages?.[0]).toMatchObject({
      content: "verified reply",
      role: "assistant",
    });
  });
  it("restores verified citation file and location metadata from saved evidence references", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        createdAt: now,
        messages: [{
          id: "m1",
          role: "assistant",
          content: "VCFO AI pricing is in the commercial plan.",
          createdAt: now,
          evidenceReferences: [{
            claimIndex: 0,
            evidenceIds: ["E1"],
            citationIds: ["C1"],
            sources: [{
              citationId: "C1",
              documentId: "doc-1",
              filename: "07-pricing-plans-and-commercial.md",
              sourceRef: "Pricing section, paragraph 4",
              chunkIndex: 3,
              location: "Paragraph 4",
            }],
          }],
        }],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const result = await api.conversation(id);
    expect(result.messages?.[0].citations).toMatchObject([{
      citationId: "C1",
      source: "07-pricing-plans-and-commercial.md",
      documentId: "doc-1",
      location: "Paragraph 4",
    }]);
    expect(result.messages?.[0].evidenceReferences?.[0].sources[0]?.filename)
      .toBe("07-pricing-plans-and-commercial.md");
  });
  it("loads recent conversations from the backend and preserves in-progress last-message state", async () => {
    let url = "";
    http.defaults.adapter = async (config) => {
      url = String(config.url);
      return {
        data: {
          conversations: [
            {
              id,
              title: "Saved run",
              updatedAt: now,
              lastMessage: {
                id: "m2",
                role: "assistant",
                content: "",
                status: "processing",
                stage: "searching",
              },
            },
          ],
          nextCursor: null,
        },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    const result = await api.conversations();
    expect(url).toBe("/api/agent/conversations");
    expect(result.conversations[0]).toMatchObject({
      id,
      title: "Saved run",
      lastMessage: { status: "processing", stage: "searching" },
    });
  });
  it("restores status and stage on persisted assistant messages", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        title: "Resumable run",
        updatedAt: now,
        messages: [
          {
            id: "m1",
            role: "user",
            content: "Find it",
            status: "completed",
            createdAt: now,
          },
          {
            id: "m2",
            role: "assistant",
            content: "",
            status: "processing",
            stage: "executing",
            createdAt: now,
          },
        ],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const result = await api.conversation(id);
    expect(result.messages?.[1]).toMatchObject({
      role: "assistant",
      content: "",
      status: "processing",
      stage: "executing",
    });
  });
  it("restores empty failed and interrupted assistant messages alongside their user questions", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        updatedAt: now,
        messages: [
          { id: "u1", role: "user", content: "First question", createdAt: now },
          {
            id: "a1",
            role: "assistant",
            content: null,
            status: "failed",
            createdAt: now,
          },
          {
            id: "u2",
            role: "user",
            content: "Second question",
            createdAt: now,
          },
          {
            id: "a2",
            role: "assistant",
            content: "",
            status: "interrupted",
            createdAt: now,
          },
        ],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const result = await api.conversation(id);
    expect(
      result.messages?.map((message) => [
        message.role,
        message.content,
        message.status,
      ]),
    ).toEqual([
      ["user", "First question", "completed"],
      ["assistant", "", "failed"],
      ["user", "Second question", "completed"],
      ["assistant", "", "interrupted"],
    ]);
  });
  it("accepts nullable titles returned for new backend conversations and shows saved user messages", async () => {
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        title: null,
        createdAt: now,
        updatedAt: now,
        messages: [
          {
            id: "m1",
            role: "user",
            content: "Where is the total?",
            createdAt: now,
            conversationId: id,
          },
        ],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    const result = await api.conversation(id);
    expect(result.title).toBe("Where is the total?");
    expect(result.messages?.[0]).toMatchObject({
      role: "user",
      content: "Where is the total?",
    });
  });
  it("accepts the backend create response containing only id and createdAt", async () => {
    http.defaults.adapter = async (config) => ({
      data: { id, createdAt: now },
      status: 201,
      statusText: "Created",
      headers: {},
      config,
    });
    const result = await api.createConversation();
    expect(result).toMatchObject({
      id,
      title: "New conversation",
      createdAt: now,
      messages: [],
    });
  });
  it("renames a tenant-owned conversation with the title DTO", async () => {
    let request: { method?: string; url?: string; data?: unknown } = {};
    http.defaults.adapter = async (config) => {
      request = {
        method: config.method,
        url: String(config.url),
        data: config.data,
      };
      return {
        data: { id, title: "Quarterly review" },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    await expect(
      api.renameConversation(id, " Quarterly review "),
    ).resolves.toEqual({ id, title: "Quarterly review" });
    expect(request.method).toBe("patch");
    expect(request.url).toBe(`/api/agent/conversations/${id}`);
    expect(JSON.parse(String(request.data))).toEqual({
      title: "Quarterly review",
    });
  });
  it("soft-deletes a conversation and removes its ID from the persistent list", async () => {
    session.setAccessToken("access");
    http.defaults.adapter = async (config) => ({
      data: {
        id,
        title: "Old conversation",
        createdAt: now,
        updatedAt: now,
        messages: [],
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    await api.conversation(id);
    let method = "";
    http.defaults.adapter = async (config) => {
      method = String(config.method);
      return {
        data: { id, deletedAt: now },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    await expect(api.deleteConversation(id)).resolves.toEqual({
      id,
      deletedAt: now,
    });
    expect(method).toBe("delete");
    expect(localStorage.getItem("sitepilot:conversationIds::")).toBe("[]");
  });
  it("parses POST agent SSE and accepts only final answer sources", async () => {
    session.setAccessToken("stream-token");
    const final = {
      answer: "Verified response",
      sources: [
        {
          citationId: "C1",
          documentId: id,
          filename: "evidence.md",
          sourceRef: "s1",
          chunkIndex: 0,
        },
      ],
      evidenceReferences: [
        { claimIndex: 0, evidenceIds: ["E1"], citationIds: ["C1"], sources: [] },
      ],
      toolsCalled: ["search"],
      citationValidation: "valid",
      conversationId: id,
      timing: { totalMs: 12 },
    };
    const stream = `event: text-delta\ndata: {"text":"draft","verification":"provisional"}\n\nevent: done\ndata: ${JSON.stringify(final)}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body))).toEqual({
          message: "question",
          conversationId: id,
        });
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer stream-token",
        );
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );
    const deltas: string[] = [];
    const result = await api.streamMessage(id, "question", (t) =>
      deltas.push(t),
    );
    expect(deltas).toEqual(["draft"]);
    expect(result.content).toBe("Verified response");
    expect(result.citations[0]?.source).toBe("evidence.md");
    expect(result.citations[0]?.citationId).toBe("C1");
    expect(result.evidenceReferences[0]?.citationIds).toEqual(["C1"]);
  });
  it("parses SSE frames split across network chunks and forwards source and final state events", async () => {
    const final = {
      answer: "Authoritative answer",
      sources: [
        {
          documentId: id,
          filename: "evidence.md",
          sourceRef: "evidence.md (line 4)",
          chunkIndex: 0,
        },
      ],
      toolsCalled: ["documentSearch"],
      citationValidation: "valid",
      conversationId: id,
      timing: { totalMs: 9 },
      discardProvisional: true,
    };
    const stream = `event: status\ndata: {"status":"started"}\n\nevent: tool-start\ndata: {"toolName":"documentSearch"}\n\nevent: clarification_required\ndata: {"question":"Which month?","missingFields":["month"]}\n\nevent: sources\ndata: {"sources":[{"documentId":"${id}","filename":"evidence.md","sourceRef":"evidence.md (line 4)","chunkIndex":0}]}\n\nevent: text-delta\ndata: {"text":"draft"}\n\nevent: done\ndata: ${JSON.stringify(final)}\n\n`;
    const bytes = new TextEncoder().encode(stream);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(bytes.slice(0, 13));
                controller.enqueue(bytes.slice(13, 61));
                controller.enqueue(bytes.slice(61));
                controller.close();
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
      ),
    );
    const events: string[] = [];
    const deltas: string[] = [];
    const answer = await api.streamMessage(
      id,
      "question",
      (value) => deltas.push(value),
      undefined,
      (event) => events.push(event),
    );
    expect(events).toEqual([
      "status",
      "tool-start",
      "clarification_required",
      "sources",
      "text-delta",
      "done",
    ]);
    expect(deltas).toEqual(["draft"]);
    expect(answer.content).toBe("Authoritative answer");
  });
  it("clears provisional stream text on text-reset and forwards verified deltas without changing the authoritative final", async () => {
    const final = {
      answer: "Final",
      sources: [],
      toolsCalled: [],
      citationValidation: "no-evidence",
      conversationId: id,
      timing: {},
    };
    const stream = `event: text-delta\ndata: {"text":"draft","verification":"provisional"}\n\nevent: text-reset\ndata: {"reason":"verification"}\n\nevent: text-delta\ndata: {"text":"Verified ","verification":"verified"}\n\nevent: text-delta\ndata: {"text":"answer","verification":"verified"}\n\nevent: done\ndata: ${JSON.stringify(final)}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
      ),
    );
    const deltas: Array<[string, string | undefined]> = [];
    const result = await api.streamMessage(
      id,
      "question",
      (text, verification) => deltas.push([text, verification]),
    );
    expect(deltas).toEqual([
      ["draft", "provisional"],
      ["", "reset"],
      ["Verified ", "verified"],
      ["answer", "verified"],
    ]);
    expect(result.content).toBe("Final");
  });
  it("surfaces a disconnected stream so the caller can reconcile from persisted conversation history", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'event: status\ndata: {"status":"started","runId":"run-1"}\n\n',
                  ),
                );
                controller.error(new TypeError("network disconnected"));
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
      ),
    );
    await expect(
      api.streamMessage(id, "question", () => undefined),
    ).rejects.toThrow();
  });
  it("posts authenticated run cancellation using the exact run ID and returns the backend cancellation state", async () => {
    session.setAccessToken("run-token");
    let path = "";
    let auth = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        path = String(input);
        auth = new Headers(init?.headers).get("Authorization") ?? "";
        return new Response(JSON.stringify({ status: "cancelling" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    await expect(api.cancelAgentRun("run/123")).resolves.toEqual({
      status: "cancelling",
      httpStatus: 202,
    });
    expect(path).toContain("/api/agent/runs/run%2F123/cancel");
    expect(auth).toBe("Bearer run-token");
  });
  it("does not invent a run ID and maps a missing remote run to not-found", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.cancelAgentRun("")).rejects.toThrow("run ID");
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(api.cancelAgentRun("missing-run")).resolves.toEqual({
      status: "not-found",
      httpStatus: 404,
    });
  });
  it.each(["cancelled", "finishing", "completed", "already-terminal"] as const)(
    "preserves the backend cancellation outcome: %s",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify({ status }), {
              status: status === "finishing" ? 409 : 200,
              headers: { "content-type": "application/json" },
            }),
        ),
      );
      await expect(api.cancelAgentRun("run-2")).resolves.toEqual({
        status,
        httpStatus: status === "finishing" ? 409 : 200,
      });
    },
  );
  it("returns unauthorized after a 401 when cookie refresh fails", async () => {
    session.setAccessToken("expired");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    );
    axios.defaults.adapter = async (config) => {
      throw new AxiosError(
        "refresh rejected",
        "ERR_BAD_REQUEST",
        config,
        undefined,
        {
          data: { error: "NO_REFRESH" },
          status: 401,
          statusText: "Unauthorized",
          headers: new AxiosHeaders(),
          config,
        },
      );
    };
    await expect(api.cancelAgentRun("run-3")).resolves.toEqual({
      status: "unauthorized",
      httpStatus: 401,
    });
    expect(session.getAccessToken()).toBeNull();
  });
  it("refreshes once after an unauthorized cancellation response and retries with the refreshed token", async () => {
    session.setAccessToken("expired-run-token");
    let calls = 0;
    const authHeaders: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        authHeaders.push(new Headers(init?.headers).get("Authorization") ?? "");
        return calls === 1
          ? new Response("{}", { status: 401 })
          : new Response(JSON.stringify({ status: "cancelled" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
      }),
    );
    axios.defaults.adapter = async (config) => ({
      data: {
        accessToken: "fresh-run-token",
        tokenType: "Bearer",
        expiresIn: 300,
        user: { id },
        tenant: { id, role: "TENANT_ADMIN" },
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    });
    await expect(api.cancelAgentRun("run-1")).resolves.toEqual({
      status: "cancelled",
      httpStatus: 200,
    });
    expect(calls).toBe(2);
    expect(authHeaders).toEqual([
      "Bearer expired-run-token",
      "Bearer fresh-run-token",
    ]);
  });
  it("provides a non-streaming ask fallback using the authenticated conversation contract", async () => {
    let body: unknown;
    http.defaults.adapter = async (config) => {
      body = config.data;
      return {
        data: {
          answer: "Fallback answer",
          sources: [
            {
              documentId: id,
              filename: "evidence.md",
              sourceRef: "evidence.md (line 4)",
              chunkIndex: 0,
            },
          ],
          toolsCalled: ["documentSearch"],
          citationValidation: "valid",
          conversationId: id,
          timing: {},
        },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    const answer = await api.askMessage(id, "question");
    expect(JSON.parse(String(body))).toEqual({
      message: "question",
      conversationId: id,
    });
    expect(answer.content).toBe("Fallback answer");
    expect(answer.citations[0]).toMatchObject({
      source: "evidence.md",
      sourceRef: "evidence.md (line 4)",
    });
  });
});
