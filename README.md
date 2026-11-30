# SitePilot — NestJS + LangGraph + TypeGraph + Prisma

Unified frontend and backend workspace. The repository root contains the NestJS/LangGraph backend; `front/` contains the React/Vite frontend. pnpm 10.10.0 is pinned for the root install. Frontend packages are declared once in the root manifest so one `pnpm install` installs both applications; use `pnpm install --frozen-lockfile` for reproducible CI/deploy builds. The existing PostgreSQL/pgvector and Redis Compose volumes are reused.

## Unified workspace setup

Requirements: Node.js 22.18+, pnpm 10.10.0 (or compatible pnpm), and Docker Compose v2. Copy `.env.example` to `.env`, set `COMPANY_WORKSPACE_ID` to the existing company workspace, and replace `AUTH_JWT_SECRET` with at least 32 random bytes. Keep provider keys and encryption keys in `.env`; never put backend secrets in `VITE_*` values.

```sh
pnpm install
pnpm run prisma:generate
docker compose up -d db redis
pnpm run prisma:deploy
pnpm run typegraph:deploy
pnpm run dev
```

The frontend uses Vite's `/api` and `/health` proxy to the local backend. Set `VITE_API_PROXY_TARGET` to override the target. Root scripts work across Windows, Linux, and macOS; `concurrently` stops both development processes when either exits.

| Command | Action |
| --- | --- |
| `pnpm run dev` | Start backend and frontend in development mode |
| `pnpm run dev:be` / `pnpm run dev:fe` | Start one app |
| `pnpm run dev:api:studio` | Start the backend API and Prisma Studio together (Ctrl+C stops both) |
| `pnpm run build` | Build backend JS and frontend assets |
| `pnpm run build:be` / `pnpm run build:fe` | Build one app |
| `pnpm run lint` / `pnpm run typecheck` / `pnpm run test` | Check and test both apps |

### Production deployment

Copy `.env.example` to `.env` and retain the database password used by any existing Compose volume. Review and back up the database before applying pending migrations. Historical migration SQL includes index changes and data cleanup, so migration deployment is an explicit step before the stack update:

```sh
docker compose build
docker compose run --rm backend pnpm run prisma:deploy
docker compose run --rm backend pnpm run typegraph:deploy
docker compose up -d --build
```

Run `docker compose up -d --build` after reviewing/applying pending migrations as above. The frontend is served at `http://<server>:8080` by default. Nginx proxies API and health requests over the private Compose network, disables buffering for SSE, and keeps authentication cookies same-origin. The confirmed existing Docker volumes `agent_sitepilot_mastra_pg` and `agent_sitepilot_mastra_redis` are named explicitly; uploads and optional Ollama models have persistent volumes. Do not use `docker compose down -v` on a server with data to preserve. Set `FRONTEND_PORT` to change the public port, and set strong authentication/encryption secrets in `.env`. The existing PostgreSQL role defaults to `sitepilot`; retain its current password for an existing volume, and rotate it separately before changing `POSTGRES_PASSWORD`.

Enable optional local Ollama with `docker compose --profile local-llm up -d ollama`, then pull `qwen3:8b` and `nomic-embed-text` using `docker compose exec ollama ollama pull <model>`. The Compose backend uses `http://ollama:11434`.

### MCP servers

Outgoing MCP connections are managed from **MCP Management → MCP Clients** in the frontend. The client uses the official TypeScript SDK's Streamable HTTP transport. Register a server endpoint on the same origin as its approved connection profile, test it, discover tools, then explicitly enable allowed tools. MCP tool IDs are namespaced and duplicate planner selections are removed. Tool descriptions and results are treated as untrusted input; execution arguments and request metadata are logged without credentials or tool output.

For Atomic, register the organization's MCP endpoint with profile ID `atomic`, choose **Each user connects their own account**, and have each authorized user connect from the MCP servers page. The existing Atomic cookie refresh flow supplies that user's bearer token to MCP calls. There is no administrator credential fallback. Keep the existing direct Atomic API integration available while migrating. The endpoint URL is deployment-specific and is not a frontend environment variable. `mcpAuthMode=NONE` is the default; per-user authentication reuses the encrypted profile credential store. Apply the additive MCP migration with `pnpm run prisma:deploy` before using MCP endpoints.

The MCP client/registry integration test uses a local Streamable HTTP server and verifies auth-header propagation. A live Atomic data retrieval test requires the organization's real MCP endpoint, account credentials, and authorized data; those are not stored in this repository or available in this development environment.

### Incoming ICN AI MCP server

The backend also serves ICN AI capabilities at `/mcp` using the official TypeScript MCP server SDK. Nginx forwards Streamable HTTP requests and SSE responses without buffering. The server is disabled by default; set `MCP_PUBLIC_URL` to the externally reachable URL ending in `/mcp`, apply the additive migration, then enable it from **MCP Management → MCP Server**. Production remote URLs and OAuth issuer URLs must use HTTPS and the issuer must share the MCP host.

Incoming clients use OAuth 2.0 `client_credentials` discovery with `client_secret_basic` and scope `mcp`. An installation owner creates a client from the management page; the generated secret is displayed once. Each credential is bound to its creating ICN AI user and tenant. Requests use that user's existing tool permissions and, for Atomic, that user's own connected account. Revoking a client or session immediately blocks its access token. This server does not advertise interactive authorization-code flow or dynamic client registration; use a client that supports the advertised client-credentials grant.

Tools are individually disabled by default and are exposed only when marked read-only and enabled. External MCP tools are excluded to prevent recursive execution. Tool arguments are schema-validated by the existing registry; results are field-masked, optionally PII-masked, and size-limited before they leave ICN AI. The management page shows live settings, dynamic tool policies, per-client allowlists, active token sessions, aggregate execution metrics, and filtered sanitized audit records. External AI services may receive prompts entered directly into their own interfaces; ICN AI cannot inspect or mask those prompts before the external service receives them.

The incoming MCP management UI requires migration `202612010002_mcp_client_tool_permissions` to support per-client tool allowlists. It is additive and leaves existing clients with `NULL` allowlists, preserving their current tenant-level exposure behavior until an owner sets an explicit client policy.

Apply the incoming-server tables with the existing migration process after reviewing the additive SQL:

```sh
pnpm run prisma:deploy
```

Then set `MCP_PUBLIC_URL=https://<company-host>/mcp` in `.env`, deploy with `docker compose up -d --build`, and enable the server in the UI. No migration is applied automatically by the application.

### Environment and troubleshooting

`.env.example` documents backend and root-level Vite settings; `front/.env.example` lists the public frontend settings for reference. Frontend packages are installed from the root manifest. Leave `VITE_API_BASE_URL` blank for the Vite dev proxy or production same-origin proxy. Vite variables are public. Compose overrides local database and Redis addresses with service names inside containers.

- Check startup with `docker compose ps` and `docker compose logs backend worker frontend`.
- If a migration fails, back up the database, inspect the SQL under `prisma/migrations/`, and run `docker compose run --rm backend pnpm run prisma:deploy` after review.
- If the UI cannot reach the API, verify backend health and use the frontend's single public origin.
- If Ollama calls fail, start the `local-llm` profile, pull the configured models, and confirm embedding dimensions.

### DTOS document storage

When DTOS credentials are configured, new document originals are uploaded to DTOS through the official `@ictas/storage-sdk` backend client; installations without DTOS credentials retain the existing local storage path. The client credential variables are backend-only (`DTOS_CLIENT_ID`, `DTOS_CLIENT_SECRET`); `DTOS_BASE_URL` may be left blank to use the SDK's published company endpoint, and `DTOS_FOLDER` defaults to `icn-ai`. The documents page streams authorized downloads and supported previews through the API; permanent DTOS URLs and credentials are never returned to the browser. The worker downloads and verifies the SDK-provided SHA-256 before parsing and indexing. PostgreSQL stores the DTOS object ID in the existing storage-key field plus provider/folder/status metadata. RAG progress and retries remain in the existing document worker and SSE event flow.

The additive `202612010001_dtos_document_storage` migration defaults existing rows to `LOCAL`, preserving their current file references. Existing local originals and the shared uploads volume are not removed or migrated automatically; new uploads use DTOS when configured and LOCAL otherwise. Keep the current uploads volume until existing files have been backed up and verified. A failed index retains its DTOS original so the existing version reindex/retry action can run without another upload. Deletion removes the stored object before deleting its database record.

Use private registry credentials only where images are built. Set both `DTOS_NPM_EMAIL` and `DTOS_NPM_TOKEN` in the build host's secret environment before `docker compose build` or `docker compose up -d --build`; Compose passes them as required BuildKit secrets to backend and frontend dependency-install steps, and the Docker images do not retain them. Configure secured `DTOS_NPM_EMAIL` and `DTOS_NPM_TOKEN` variables in GitHub Actions and Bitbucket Pipelines to install the private SDK. Do not put these credentials in `VITE_*` variables, runtime `.env` files, or frontend image build arguments. The checked-in `.npmrc` reads them from environment variables; no credentials are stored in Git. Both are required for fresh installs and Docker builds.

The authenticated `GET /api/documents/storage/health` endpoint uses the SDK's authenticated `list(1)` request as its connectivity check. Set backend client credentials in `.env` to enable DTOS storage; without them, new uploads use local storage. Restart the backend and worker after changing storage settings. For private registry build failures, verify the build host/Actions secret; for DTOS API failures, inspect sanitized backend logs and verify outbound access and the DTOS client permissions. The development environment has no DTOS client credentials, so live upload, preview/download checksum, deletion, and indexing against company storage must be verified in an authorized company environment.

## Architecture

## Architecture

- NestJS exposes authenticated HTTP endpoints.
- LangGraph is the only agent orchestration path. Its request-scoped graph routes, plans, executes authorized tools, collects evidence, composes answers, and gates citations.
- Planner and answer models are independently configurable. LangGraph supports OpenAI, OpenRouter, Ollama, and Google/Gemini through one OpenAI-compatible model factory.
- TypeGraph owns document ingestion, embeddings, pgvector, semantic/BM25 hybrid retrieval and source chunks.
- Prisma stores application metadata, conversation state, LLM runtime settings, registered models, and redacted per-invocation usage metadata.
- Ollama provides local `qwen3:8b` inference and `nomic-embed-text` 768-dimensional embeddings.

## Setup

```bash
pnpm install
cp .env.example .env
pnpm run prisma:generate
docker compose up -d db
pnpm run prisma:deploy
pnpm run typegraph:deploy
pnpm run typecheck
pnpm run test
pnpm run dev
```

Choose Router, Planner, and Answer providers/models and add cloud API keys in the LLM Settings page. The backend needs `LLM_CREDENTIALS_ENCRYPTION_KEY` to encrypt UI-managed keys. `AGENT_PROVIDER` and `AGENT_MODEL` seed shared model defaults; each role can be configured independently. `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and `OPENAI_API_KEY` remain supported as credential fallbacks. `pnpm run prisma:deploy` applies additive migrations; it does not reset the database.

Default API: `http://127.0.0.1:3220`. Development database: `postgres://sitepilot:sitepilot@localhost:5444/sitepilot`.

### Runtime model registry and token analytics

`AGENT_PROVIDER`, `AGENT_MODEL`, and `OLLAMA_THINK` (plus the optional history, timeout, and TypeGraph threshold settings) seed database runtime settings without overwriting existing database values. Each new agent request reads one immutable model snapshot from PostgreSQL, so separate API instances see installation-owner changes on the next request. Ollama discovery reads the trusted `OLLAMA_BASE_URL` and confirms tool capability through `/api/show`; OpenRouter free models are read from its public model catalog and require tool plus structured-output support; OpenAI models are discovered from the official model catalog when an `OPENAI_API_KEY` fallback or encrypted credential is configured. Only API keys stay backend-only. UI-managed credentials require `LLM_CREDENTIALS_ENCRYPTION_KEY` (32 random bytes encoded as base64) and are encrypted with AES-256-GCM; environment keys remain supported as fallbacks. Embedding and TypeGraph ingestion configuration remains independent.

Global provider/model/runtime endpoints require a JWT for the configured installation owner (`INSTALLATION_OWNER_USER_ID`). User usage analytics is authenticated and scoped to the caller:

```text
GET  /api/admin/llm/settings
POST /api/admin/llm/settings
GET  /api/admin/llm/models
POST /api/admin/llm/models                 {"provider":"google","modelId":"google/gemini-3.6-flash"}
GET  /api/admin/llm/usage?period=today|yesterday|daily|weekly|last7days|monthly|last30days
GET  /api/admin/llm/usage?from=<ISO>&to=<ISO>&groupBy=date|provider|model&provider=<provider>&modelId=<exact-id>
```

Example switching and reporting requests:

```sh
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3220/api/admin/llm/models
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \\
  -d '{"AGENT_PROVIDER":"ollama","AGENT_MODEL":"qwen3:8b"}' http://127.0.0.1:3220/api/admin/llm/settings
curl -H "Authorization: Bearer $TOKEN" 'http://127.0.0.1:3220/api/admin/llm/usage?period=last7days&groupBy=model'
```

Settings return `{settings, secrets:{geminiConfigured,openrouterConfigured}}`; model results preserve exact provider/model identifiers. Usage results return `timezone`, UTC `from`/`to`, `groupBy`, and grouped `data` with invocation count, input/output/total/cached/reasoning tokens, missing usage count, and average latency. Provider usage values are recorded by LangGraph callbacks; unavailable token counts remain null. No prompt or document contents and no prices/costs are stored. The new additive migration is `202611130001_runtime_llm_registry_usage`; run `pnpm run prisma:generate` then `pnpm run prisma:deploy` after reviewing the migration in the target environment. Stop the local API and document worker before generating Prisma so Windows can replace the query-engine DLL. Do not run the deploy command against production without the normal production approval.

## API

Protected routes require a valid bearer JWT. Register with `{ "username", "password" }` and log in with the same fields at `/api/auth/register` and `/api/auth/login`. Registration does not issue a session; login returns an access token and an HttpOnly refresh cookie. Existing users are assigned a stable username by the additive migration and may continue to log in by their existing email during frontend migration. The API no longer accepts workspace selection, membership management, roles, or shared development API keys.

Global LLM settings, credentials, model selection, and worker administration fail closed until `INSTALLATION_OWNER_USER_ID` is set to the selected user's database ID. Find that ID locally with `SELECT id FROM users WHERE username = '<username>';`, set it in the backend environment, and restart the API. The owner is a single installation-level trust anchor; tenant/member role records remain in PostgreSQL for data preservation but are no longer used for API authorization.

Conversation history is bounded by `AGENT_HISTORY_MESSAGES` and `AGENT_HISTORY_MESSAGE_CHARS`. Conversations, memories, and usage logs are scoped to the authenticated user. Documents retain their existing shared installation workspace behavior; retrieval continues to use server-side authorization filters. Verified document references and active selections are persisted per conversation and revalidated against the authenticated user on retrieval. Personal memory is explicit and user-managed (it is not extracted from every message): use `GET/POST /api/agent/memories` and `PATCH/DELETE /api/agent/memories/:id`. Entries are bounded and reject credential-like content. Conversation summaries and evidence references are context hints only; document content remains untrusted and must be retrieved and authorized again.

### Build and tests

```bash
pnpm run prisma:generate
pnpm run lint
pnpm run build
pnpm run typecheck
pnpm run test:unit
pnpm run test
```

On Windows, stop the local API and document worker before `prisma:generate`; running Node processes can lock `query_engine-windows.dll`. The generate script checks for workspace processes and prints the blocking PIDs before exiting.

The test harness also exposes `pnpm run test:integration` for opt-in `*.e2e.test.ts` files; run it only with the isolated service environment and variables documented by each test. Named scripts include `pnpm run test:e2e:stream`, `pnpm run test:e2e:documents`, and `pnpm run test:e2e:typegraph`. These suites require PostgreSQL, Redis, TypeGraph, worker, and local model services as applicable. Live Gemini checks consume quota and should be run only when quota is available. GitHub Actions runs lint, typecheck, build, and the non-E2E regression suite on pushes and pull requests.

```bash
curl -X POST http://127.0.0.1:3220/api/agent/ask \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H 'content-type: application/json' \
  -d '{"message":"What are the document requirements?"}'

curl -N -X POST http://127.0.0.1:3220/api/agent/stream \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H 'content-type: application/json' \
  -d '{"message":"What are the document requirements?"}'
```

The stream is a POST SSE response, so browser clients should use `fetch()` and read `response.body` with a streaming reader. `EventSource` cannot submit POST requests. Aborting the browser fetch disconnects only the SSE transport; the backend continues generation and persists the result.

LangGraph currently makes planner and answer calls with provider retries disabled and has no model fallback. Ollama stays local when selected; cloud providers are called only when explicitly selected for a role.

```js
const response = await fetch('/api/agent/stream', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
  body: JSON.stringify({ message, conversationId }),
  signal: abortController.signal,
});
const reader = response.body.getReader();
const decoder = new TextDecoder();
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  handleSseText(decoder.decode(value, { stream: true }));
}
```

Client reducer guidance: display the single assembled `text-delta` after generation and replace visible text with `done.answer` on `done`. On `error` or `cancelled`, stop treating the turn as active. Retain the `runId` from `status`; the cancel button should POST the cancel route with the same bearer token. Do not treat `AbortController.abort()` on the stream request as cancellation of backend work.

### SSE event contract

Frames use standard `event: <name>` and `data: <JSON>` lines.

Example safe frames (IDs and answer text are illustrative):

```text
event: status
data: {"status":"started","runId":"<opaque-uuid>","conversationId":"<owned-conversation-uuid>"}

event: tool-start
data: {"toolName":"documentSearch"}

event: text-delta
data: {"text":"Prepared answer","verification":"unverified"}

event: done
data: {"answer":"Prepared answer","sources":[],"evidenceReferences":[],"citationValidation":"valid"}
```

- `status`: `{status:"started",runId,conversationId,turnId}`. `runId` is opaque and is used by the authenticated cancel endpoint. The response includes `orchestration:"langgraph"`.
- `stage`: `{stage,status,message,toolName?}` reports graph progress. Current stage IDs include `routing`, `planning`, `tool_execution`, `evidence_collection`, `source_resolution`, `evidence_validation`, `answer_provider`, `finalization`, and `completed`; `status` is `in_progress` or `completed`. `toolName` is present when a backend tool is running.
- `step-start`, `step-finish`: safe step index and elapsed/token usage values; prompts and model IDs are omitted.
- `tool-start`: allowlisted `toolName`; arguments are omitted.
- `sources`: citations produced by TypeGraph retrieval.
- `tool-finish`: allowlisted tool name, duration and source count; raw tool output is omitted.
- `text-delta`: one deterministic assembled response arrives as `{text,verification:"unverified"|"not_required"}` after answer generation. `done.answer` is authoritative. Evidence references use structured IDs in `done.evidenceReferences`; resolved source metadata is supplied separately.
- `done`: final answer, TypeGraph source references, tool names, citation validation state and request telemetry.
- `error`: safe error code only; no provider error body, credentials, or generated answer text.
- `cancelled`: `{runId,status:"cancelled",executionSettled:true,providerStopConfirmed:false,ackLatencyMs}` means the local LangGraph execution settled after its abort signal. It does not assert that a remote provider stopped computation.

The initial `status` event includes an opaque `runId`. An authenticated owner can call `POST /api/agent/runs/:runId/cancel`. The route is idempotent and returns `status:"cancelling"` until the local execution settles, `cancelled` when it settles, `finishing` if the final response is already being persisted, or the existing terminal state. A foreign or unknown run returns the same `404` response. The in-memory registry is bounded to 48 concurrent runs per API process and 2 per user; terminal records expire after two minutes. Cancellation propagates `AbortSignal` to LangGraph, model calls, and TypeGraph search where SDK APIs support it. The provider may continue remote computation after the client abort; this API does not claim otherwise.

On `done`, set rendered assistant content to `done.answer` as the authoritative value (replace, do not append). On `error`, render the safe error code. On `cancelled`, render a cancelled/interrupted state, not a completed answer. Preserve text exactly as delivered so Arabic/RTL and Markdown are not corrupted; render Markdown only after applying the event protocol. A network disconnect or browser fetch abort does not cancel generation; use the cancel endpoint while connected or reload the persisted conversation after a disconnect. API restart drops process-local run IDs. Graceful shutdown aborts active execution and waits at most 1.5 seconds for local calls to settle; there is no cross-process cancellation recovery. If multiple API replicas are introduced, route cancellation to the originating replica or add authenticated Redis Pub/Sub coordination keyed by opaque run ID and owner identity. Evidence source identity, tenant scope, source provenance, and structured result provenance are validated before the Answer Provider runs. There is no post-answer verification, source resolution, citation repair, or regeneration.

To start a conversation, POST `/api/agent/conversations`; pass its `id` as `conversationId` to `/ask` or `/stream`. GET `/api/agent/conversations` lists recent owned conversations and each latest message; GET `/api/agent/conversations/:id` returns the bounded message history. Each turn stores the user message and a pending assistant message before generation. Assistant messages include `status` (`processing`, `completed`, `interrupted`, or `failed`) and `stage` (`thinking`, `planning`, `searching`, `executing`, `composing`, `validating`, etc.). Disconnecting the SSE client does not cancel the turn; generation continues and persists its final answer. A process crash is reconciled to `interrupted` when its request timeout has elapsed. Tenant and owner scope come from server authentication, never from request content. While auth is the shared development key, all development requests share the configured owner scope.

### Document catalog pagination and conversation scroll

- `GET /api/documents?page=1&limit=20&search=Orion&status=ready&fileType=pdf` returns `{ documents, meta }`. This replaces the previous bare document array. Search is a literal case-insensitive filename substring; status/type filters and totals are tenant-scoped. `meta` includes page, limit, count, total, totalPages and next/previous-page flags.
- `GET /api/agent/conversations?limit=50&cursor=<nextCursor>` returns owned conversations and `meta { limit, count, hasMore, nextCursor, direction: "older" }`.
- `GET /api/agent/conversations/:id?limit=100&cursor=<nextCursor>` returns conversation fields, a chronological batch of messages and the same cursor metadata. Prepend older message batches when scrolling upward. Existing top-level `hasMore`/`nextCursor` remain available.
- The frontend owns scroll events. Pagination does not send additional model context or add persistent memory. See the [Arabic API contract and integration notes](docs/PAGINATION_API_AR.md) for request/response examples, limits, reset rules and error behavior.

### Document versions

The existing `POST /api/documents/upload` remains the first-version upload API and still returns `{ document, duplicate, version }`. Version uploads use `POST /api/documents/:id/versions` with multipart `file` and optional `reason` (up to 500 characters). Repeated content within the same logical document returns `duplicate: true` and the existing version.

- `GET /api/documents/:id/versions?page=1&limit=20` returns `{ documentId, activeVersionId, page, limit, total, versions }`.
- `GET /api/documents/:id/versions/:versionId` returns immutable version metadata and an `active` flag.
- `POST /api/documents/:id/versions/:versionId/restore` reindexes retained historical bytes in a fresh generation, then switches the active pointer only after indexing succeeds. It returns a queued job shape.
- `POST /api/documents/:id/versions/:versionId/reindex` queues an idempotent new index generation and returns `{ documentId, versionId, jobId, indexGeneration, status }`.
- `POST /api/documents/:id/versions/:versionId/cancel` requests cancellation of that version job. The usual `/api/jobs/:jobId` endpoint reports per-version progress.

Version records include `id`, `documentId`, `versionNumber`, `filename`, `checksum`, `fileSize`, `mimeType`, `uploadedAt`, `uploadedBy`, `status`, `indexedChunkCount`, `chunkingStrategy`, `chunkerVersion`, `embeddingModel`, `embeddingDimensions`, `replacementReason`, and index-generation values. Internal storage paths are not returned. Version status is `queued`, `processing`, `ready`, `failed`, or `cancelled`; a failed replacement never changes `activeVersionId`.

The installed TypeGraph SDK 0.6.0 accepts a document’s text and document-level metadata but does not expose pre-chunked input or per-chunk metadata. SitePilot therefore writes each generated chunk as a deterministic TypeGraph document, with `documentId`, `documentVersionId`, `indexGeneration`, `chunkId`, `chunkIndex`, `chunkCount`, `contentHash`, and source-location metadata. Citations preserve version and chunk identity. Search filters to the active version and generation; after a successful pointer switch, superseded vectors are pruned. The current SDK has no metadata filter in its public search options, so the service fetches a bounded candidate set before applying the active-version check. Pruning is best effort after publication; if cleanup fails, stale candidates remain hidden by the active-version check and a retry/reconciliation may be needed to reclaim index space.

Chunk limits can be tuned with `SITEPILOT_CHUNK_MAX_TOKENS`, `SITEPILOT_CHUNK_TARGET_TOKENS`, `SITEPILOT_CHUNK_MIN_TOKENS`, and `SITEPILOT_CHUNK_OVERLAP_TOKENS`. Counts use a conservative local estimator rather than a model tokenizer; no paid tokenizer or LLM is required. Existing legacy indexes remain searchable until their document receives a versioned replacement.

## Retrieval and safety

- TypeGraph is the only RAG engine. Do not add Prisma chunk/vector tables or custom ranking SQL.
- TypeGraph uses the server-configured tenant ID; tool arguments cannot choose a tenant.
- Prisma migrations create application tables only; TypeGraph deployment remains separate.
- The stream emits events from the LangGraph execution. It forwards only allowlisted lifecycle, tool progress, safe citation metadata and user-facing text events. Reasoning and raw events are not sent.
- Request timeout defaults to 180 seconds. Client disconnects abort the LangGraph run. Incomplete assistant turns are not persisted.
- Qwen3 `think` is controlled with `OLLAMA_THINK` (default false in `.env.example`). Set true to enable reasoning. Local model and hardware performance varies.
- Telemetry reports provider-reported token counts when available; otherwise counts, tokens/second and model load time are `null`. Model inference duration is recorded by LangGraph model callbacks; TTFT is measured to the first user-visible text delta.

## Tests

`pnpm run test` runs the unit suite. For a running local API, installed local Ollama models and the synthetic pricing fixture already indexed in the isolated development TypeGraph, run:

```bash
AGENT_E2E_URL=http://127.0.0.1:3220 AGENT_E2E_BEARER="$TOKEN" pnpm run test:e2e:stream
```

This real integration test checks LangGraph tool events, multiple text deltas before `done`, a verified citation and persisted conversation messages.

The synchronous `/ask` compatibility and two-turn history test is available as `pnpm run test:e2e:ask` under the same environment requirements.

### Excel ranking and drawing evidence

The workflow accepts requests such as “Top five employees by violation count in
2025” and “How many safety violations do they have?”. A ranked result from a single
sheet can be reused in a later turn of the same conversation. Its sheet, version,
selected values and applicable filters are used to constrain the SQL query. Apply
the additive migration with `pnpm run prisma:deploy` against your development
database before starting the updated API.

Set `OLLAMA_VISION_MODEL` on the document worker to an installed local Ollama
vision model. Upload PNG/JPEG files normally. PDF pages are checked for
extractable-text coverage; sparse or image-only pages are rendered and sent to
the local model for OCR, while searchable pages keep normal text extraction.
Mixed PDFs therefore retain native text and OCR text with their physical page
numbers. Files ending in `.drawing.pdf` continue to use the drawing-specific
vision extraction and remain limited to eight physical pages. If a scanned PDF
needs OCR and no local vision model is configured, the job fails with
`OCR_VISION_NOT_CONFIGURED` rather than retrying text parsing. Room schedules
are searchable text and do not enter the SQL analytics tables.

To compare revisions, upload them as separately named documents and mention both
names in the question. The comparison requires citations from both documents.
The workflow keeps ordinary active-version filtering. Visual readings, including
printed dimensions and schedule cells, are marked unverified and should be checked
against the original. The workflow does not calculate dimensions from image scale.

### Registering a read-only backend tool

Inject the exported `BackendTools` provider from `AgentModule` into the owning
Nest provider and register the tool during module initialization.

```ts
backendTools.register({
  id: 'employee_count',
  description: 'Count registered employees in a department.',
  input: z.strictObject({ department: z.string().min(1).max(80) }),
  authorize: (principal) => principal.userId === config.installationOwnerUserId,
  execute: async ({ department }, principal, signal) => {
    const count = await directory.countEmployees(principal.tenantId, department, signal);
    return `Registered employees: ${count}`;
  },
});
```

The handler must independently enforce resource authorization and use the
server-provided principal for user scoping. It must honor the abort signal.
The registry is intended for read-only handlers. Tool summaries are displayed
verbatim and are kept separate from document evidence. The existing planner can
select a registered tool alone or pair it with TypeGraph retrieval.

# LLM administration API (backend contract)

All global routes below require a JWT in `Authorization: Bearer <token>` for the configured installation owner. Usage analytics is available to authenticated users and is scoped to the caller's user ID. Swagger documents these routes at `/api/docs` outside production.

```http
GET  /api/admin/llm/settings
POST /api/admin/llm/settings
GET  /api/admin/llm/models
POST /api/admin/llm/models
GET  /api/admin/llm/usage?period=daily|weekly|monthly
GET  /api/admin/llm/usage?from=2026-11-01T00:00:00Z&to=2026-11-14T00:00:00Z&groupBy=date|provider|model
```

Example requests:

```sh
curl -H "Authorization: Bearer $TOKEN" http://localhost:3220/api/admin/llm/settings
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"AGENT_PROVIDER":"ollama","AGENT_MODEL":"qwen3:8b"}' http://localhost:3220/api/admin/llm/settings
curl -H "Authorization: Bearer $TOKEN" http://localhost:3220/api/admin/llm/models
curl -H "Authorization: Bearer $TOKEN" 'http://localhost:3220/api/admin/llm/usage?period=monthly&groupBy=model'
```

`POST /settings` accepts only `AGENT_PROVIDER`, `AGENT_MODEL`, `OLLAMA_THINK`, `AGENT_HISTORY_MESSAGES`, `AGENT_HISTORY_MESSAGE_CHARS`, `AGENT_REQUEST_TIMEOUT_MS`, and `TYPEGRAPH_MIN_SCORE`. Secret values are never returned; settings response includes configured flags for Gemini, OpenRouter, and OpenAI. Credential save, revoke, and connection-test endpoints are documented in `docs/llm-models-and-usage.md`; generic runtime settings cannot write credentials. Usage responses contain token counts only and use Europe/Istanbul date buckets.

On an offline Windows workstation with Prisma engines already installed in pnpm's dependency tree, generation can use the local 6.19.3 binaries rather than fetching checksums:

```powershell
$env:PRISMA_SCHEMA_ENGINE_BINARY = (Resolve-Path 'node_modules/@prisma/engines/schema-engine-windows.exe').Path
$env:PRISMA_QUERY_ENGINE_LIBRARY = (Resolve-Path 'node_modules/@prisma/engines/query_engine-windows.dll.node').Path
$env:PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING = '1'
node node_modules/prisma/build/index.js validate
node node_modules/prisma/build/index.js generate
```

If Node cannot spawn `tsx`/esbuild workers in a restricted shell, emit tests locally and run them in-process (E2E tests remain skipped unless their documented services and flags are configured):

```powershell
node node_modules/typescript/bin/tsc --noEmit false --outDir .test-build --declaration false
node --test --test-isolation=none .test-build/test/*.test.js
```
