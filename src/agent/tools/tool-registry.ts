import { z } from 'zod';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { StructuredDataService } from '../../documents/structured-data.service.js';
import type { TypegraphService } from '../../typegraph/typegraph.service.js';
import type { BackendTools } from './backend-tools.js';
import type { StructuredSelection } from '../conversation/structured-selection.js';
import { mergeRetrievalEvidence } from '../graph/retrieval-policy.js';
import { jsonSchema, stripSecurityAnnotations } from './custom-http-tool.js';
import { config } from '../../config.js';
import { resolveProviderTrust } from '../../privacy/privacy-policies.js';

export const rowFilterSchema = z.object({
  columnName: z.string().min(1).max(250),
  operator: z.enum(['EQ', 'CONTAINS', 'GT', 'GTE', 'LT', 'LTE']),
  value: z.string().max(1000),
});

export const builtinToolSchemas = {
  document_search: z.object({
    query: z.string().min(2).max(600),
    source: z.string().min(1).max(500).optional(),
    documentId: z.string().uuid().optional(),
    folder: z.string().min(1).max(500).optional(),
    mode: z.enum(['relevant', 'document']).optional(),
    offset: z.number().int().min(0).max(100000).optional(),
  }),
  list_documents: z.object({}),
  dataset_discovery: z.object({ documentId: z.string().uuid().optional() }),
  structured_data_lookup: z.object({ value: z.string().min(1).max(250) }),
  structured_data_analytics: z.object({
    operation: z.enum(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP_BY', 'DISTINCT']),
    columnName: z.string().min(1).max(250).optional(),
    documentId: z.string().uuid().optional(),
    sheetName: z.string().max(250).optional(),
    groupLimit: z.number().int().min(1).max(100).optional(),
    filters: z.array(rowFilterSchema).max(8).optional(),
  }),
  structured_row_lookup: z.object({
    documentId: z.string().uuid().optional(),
    sheetName: z.string().max(250).optional(),
    filters: z.array(rowFilterSchema).min(1).max(8),
    limit: z.number().int().min(1).max(25).optional(),
  }),
};

export type ToolCatalogEntry = { id: string; description: string; input: unknown; output?: unknown; version?: number; readOnly?: boolean; source?: string };
export type CachedToolEvidence = {
  toolId: string;
  version: number;
  input: unknown;
  inputSchema?: unknown;
  data: unknown;
  outputSchema?: unknown;
  classification?: string;
  invocationId?: string;
  capturedAt: string;
};
export type ToolEvidenceResult = { name: string; result: unknown; kind?: 'documents' | 'structured' | 'tool'; classification?: string; version?: number; sourceLimitations?: string[]; input?: unknown; inputSchema?: unknown; outputSchema?: unknown; invocationId?: string; capturedAt?: string };
export type ToolExecutionContext = {
  principal: AuthPrincipal;
  route?: 'workspace' | 'conversation';
  signal: AbortSignal;
  requestId: string;
  invocationId?: string;
  previousSelection?: StructuredSelection;
  maxContextChars: number;
  catalog: ToolCatalogEntry[];
  backendTools?: BackendTools;
  progress?: (event: string, data: Record<string, unknown>) => Promise<void> | void;
  restore: (value: unknown, schema?: unknown) => unknown;
};
export type PlannedToolSelection = { id: string; args: unknown };

type RegisteredTool = {
  id: string;
  progressName?: string;
  description: string;
  schema: z.ZodTypeAny;
  answerStrategy?: 'document-inventory' | 'dataset-inventory' | 'structured-rows';
  authorize: (args: unknown, context: ToolExecutionContext) => boolean;
  execute: (args: any, context: ToolExecutionContext) => Promise<unknown>;
  evidence: (result: unknown, args: unknown, context: ToolExecutionContext) => ToolEvidenceResult;
};

const scoped = (context: ToolExecutionContext) =>
  Boolean(context.principal.tenantId && context.principal.userId);

export function plannedToolSelections(
  plan: {
    operation: string;
    toolId?: string;
    query?: string;
    source?: string;
    args?: Record<string, unknown>;
    steps?: Array<{
      operation: string;
      query?: string;
      source?: string;
      toolId?: string;
      args?: Record<string, unknown>;
    }>;
  },
  message: string,
): PlannedToolSelection[] {
  const selections = plan.operation === 'sequence' ? (plan.steps ?? []) : [plan];
  const planned = selections.flatMap((step) => {
    if (step.operation === 'retrieve')
      return [
        {
          id: 'document_search',
          args: {
            ...(step.args ?? {}),
            query: step.query ?? message,
            ...(step.source ? { source: step.source } : {}),
          },
        },
      ];
    if (step.operation === 'registered_tool' && step.toolId)
      return [{ id: step.toolId, args: step.args ?? {} }];
    return [];
  });
  return planned;
}

export function createAgentToolRegistry(deps: {
  typegraph: TypegraphService;
  structuredData?: StructuredDataService;
  backendTools?: BackendTools;
  executionContext?: { conversationId: string; logicalRequestId: string };
}) {
  const builtin = new Map<string, RegisteredTool>();
  const register = (tool: RegisteredTool) => {
    if (builtin.has(tool.id)) throw new Error('DUPLICATE_AGENT_TOOL_ID');
    builtin.set(tool.id, tool);
  };

  register({
    id: 'document_search',
    progressName: 'documentSearch',
    description: 'Retrieve authorized indexed document passages by content, document ID, exact or partial filename, prior authorized document reference, or persisted storage folder. If a filename matches multiple active documents, ask which one. Use document mode for whole-document requests; it pages active chunks within the available context and reports measured coverage. Folder metadata comes from the stored document record; the TypeGraph collection is identified separately. A PDF narrative is document content; structured dataset tools are only for actual CSV/Excel rows and columns.',
    schema: builtinToolSchemas.document_search,
    authorize: (_args, context) => scoped(context),
    execute: async ({ query, source, documentId, folder, mode = 'relevant', offset = 0 }, context) => {
      const startedAt = performance.now();
      const documentMode = mode === 'document';
      const contextLimit = Math.max(1, Math.floor(Math.min(context.maxContextChars, config.answerMaxContextChars) * 0.6));
      const emptyResult = () => ({
        query,
        hits: [] as Awaited<ReturnType<TypegraphService['searchDocuments']>>['hits'],
        timing: { embeddingMs: 0, retrievalMs: 0, searchMs: 0 },
        diagnostics: { candidateDocumentCount: 0, returnedChunkCount: 0, activeChunkCount: 0, belowThresholdChunkCount: 0, acceptedChunkCount: 0 },
      });
      const needDocumentResolution = Boolean(source || documentId || folder || documentMode);
      const listed = needDocumentResolution
        ? (await deps.typegraph.listDocuments(context.principal.tenantId, context.principal.userId)).documents
        : [];
      const normalize = (value: string) => value.normalize('NFC').toLocaleLowerCase();
      const listedMetadata = needDocumentResolution
        ? await deps.typegraph.getAuthorizedDocumentMetadata(listed.map((document) => document.id), context.principal.tenantId)
        : [];
      const metadataById = new Map(listedMetadata.map((item) => [item.documentId, item]));
      const folderDocuments = folder
        ? listed.filter((document) => normalize(metadataById.get(document.id)?.storageFolder ?? '').includes(normalize(folder)))
        : listed;
      if (folder && !folderDocuments.length) return { ...emptyResult(), resolution: { status: 'not_found' } };
      let resolvedDocument = documentId ? folderDocuments.find((document) => document.id === documentId) : undefined;
      if (documentId && !resolvedDocument) return { ...emptyResult(), resolution: { status: 'not_found' } };
      if (!documentId && source) {
        const requested = normalize(source.trim());
        const exact = folderDocuments.filter((document) => normalize(document.name) === requested);
        const matches = exact.length ? exact : folderDocuments.filter((document) => normalize(document.name).includes(requested));
        if (matches.length > 1)
          return { ...emptyResult(), resolution: { status: 'ambiguous', candidates: matches.slice(0, 8).map(({ id, name }) => ({ id, name, ...metadataById.get(id) })) } };
        resolvedDocument = matches[0];
        if (!resolvedDocument) return { ...emptyResult(), resolution: { status: 'not_found' } };
      }

      const search = (searchQuery: string, ids?: string[], pageOffset = 0) =>
        deps.typegraph.searchDocuments(
          searchQuery,
          documentMode ? 4 : source ? 64 : 8,
          context.principal.tenantId,
          context.principal.userId,
          context.signal,
          documentMode ? 0 : undefined,
          pageOffset,
          documentMode ? 32 : 8,
          ids,
        );
      const allHits = new Map<string, Awaited<ReturnType<TypegraphService['searchDocuments']>>['hits'][number]>();
      let candidateDocumentCount = 0;
      let returnedChunkCount = 0;
      let activeChunkCount = 0;
      let belowThresholdChunkCount = 0;
      let embeddingMs = 0;
      let retrievalMs = 0;
      let nextOffset = Math.max(0, offset);
      let pagesProcessed = 0;
      let result: ReturnType<typeof emptyResult> & {
        documentLocations?: Awaited<ReturnType<TypegraphService['getAuthorizedDocumentMetadata']>>;
        resolution?: { status: string; candidates?: Array<{ id: string; name: string }> };
      } = emptyResult();

      if (documentMode && !resolvedDocument) {
        const discovery = await search(source ? `${query} ${source}` : query, folder ? folderDocuments.map((document) => document.id) : undefined);
        result = discovery;
        embeddingMs += discovery.timing.embeddingMs;
        retrievalMs += discovery.timing.retrievalMs;
        const discoveredIds = [...new Set(discovery.hits.map((hit) => hit.citation.documentId))];
        if (discoveredIds.length > 1) {
          const names = new Map(listed.map(({ id, name }) => [id, name]));
          return { ...result, resolution: { status: 'ambiguous', candidates: discoveredIds.slice(0, 8).map((id) => ({ id, name: names.get(id) ?? id, ...metadataById.get(id) })) } };
        }
        if (discoveredIds.length === 1) resolvedDocument = folderDocuments.find((item) => item.id === discoveredIds[0]);
        if (!resolvedDocument && folderDocuments.length === 1) resolvedDocument = folderDocuments[0];
        if (!resolvedDocument) return { ...result, resolution: { status: 'not_found' } };
      }

      const metadata = resolvedDocument
        ? (await deps.typegraph.getAuthorizedDocumentMetadata([resolvedDocument.id], context.principal.tenantId))[0]
        : undefined;
      const allowedIds = resolvedDocument ? [resolvedDocument.id] : folder ? folderDocuments.map((document) => document.id) : undefined;
      const retrievalQuery = documentMode && resolvedDocument
        ? resolvedDocument.name
        : source ? `${query} ${source}` : query;
      const maxPages = documentMode
        ? Math.max(1, Math.min(32, Math.ceil(Math.max((metadata?.indexedChunkCount ?? 32) - offset, 1) / 32)))
        : 1;

      for (let page = 0; page < maxPages; page++) {
        const pageResult = await search(retrievalQuery, allowedIds, nextOffset);
        result = pageResult;
        pagesProcessed++;
        embeddingMs += pageResult.timing.embeddingMs;
        retrievalMs += pageResult.timing.retrievalMs;
        candidateDocumentCount = Math.max(candidateDocumentCount, pageResult.diagnostics.candidateDocumentCount);
        returnedChunkCount += pageResult.diagnostics.returnedChunkCount;
        activeChunkCount += pageResult.diagnostics.activeChunkCount;
        belowThresholdChunkCount += pageResult.diagnostics.belowThresholdChunkCount;
        let newHits = 0;
        for (const hit of pageResult.hits) {
          const key = `${hit.citation.documentId}:${hit.citation.documentVersionId ?? 'legacy'}:${hit.citation.chunkId ?? hit.citation.chunkIndex}`;
          if (!allHits.has(key)) newHits++;
          allHits.set(key, hit);
        }
        nextOffset += pageResult.diagnostics.returnedChunkCount;
        const chars = [...allHits.values()].reduce((sum, hit) => sum + hit.content.length, 0);
        if (!documentMode || pageResult.diagnostics.returnedChunkCount < 32 || newHits === 0 || chars >= contextLimit) break;
      }

      const orderedHits = [...allHits.values()].sort((a, b) => a.citation.chunkIndex - b.citation.chunkIndex);
      const hits = mergeRetrievalEvidence([orderedHits], metadata?.indexedChunkCount ?? orderedHits.length, contextLimit)
        .sort((a, b) => a.citation.chunkIndex - b.citation.chunkIndex);
      const included = new Set(hits.map((hit) => hit.citation.chunkId ?? `${hit.citation.documentId}:${hit.citation.chunkIndex}`));
      const expectedChunks = metadata?.indexedChunkCount ?? null;
      const complete = documentMode && offset === 0 && expectedChunks !== null && included.size === expectedChunks && allHits.size === expectedChunks;
      const coverage = documentMode
        ? { offset, nextOffset, pageSize: 32, pagesProcessed, expectedChunks, returnedChunks: allHits.size, includedChunks: included.size, complete }
        : undefined;
      const documentIds = [...new Set([
        ...hits.map((hit) => hit.citation.documentId),
        ...(resolvedDocument ? [resolvedDocument.id] : folder ? folderDocuments.map((document) => document.id) : []),
      ])];
      const documentLocations = await deps.typegraph.getAuthorizedDocumentMetadata(documentIds, context.principal.tenantId);
      result = {
        ...result,
        query,
        hits,
        timing: {
          embeddingMs,
          retrievalMs,
          searchMs: Math.max(0, Math.round(performance.now() - startedAt)),
        },
        diagnostics: {
          candidateDocumentCount,
          returnedChunkCount,
          activeChunkCount,
          belowThresholdChunkCount,
          acceptedChunkCount: hits.length,
        },
        documentLocations,
      };
      console.info(JSON.stringify({
        event: 'document_retrieval_diagnostic',
        requestId: context.requestId,
        route: context.route ?? 'workspace',
        selectedToolId: 'document_search',
        retrievalMode: mode,
        offset: coverage?.offset ?? 0,
        candidateDocumentCount: result.diagnostics.candidateDocumentCount,
        returnedChunkCount: result.diagnostics.returnedChunkCount,
        activeChunkCount: result.diagnostics.activeChunkCount,
        belowThresholdChunkCount: result.diagnostics.belowThresholdChunkCount,
        acceptedChunkCount: result.hits.length,
        includedChunkCount: coverage?.includedChunks ?? result.hits.length,
        expectedChunkCount: coverage?.expectedChunks ?? null,
        pageCount: coverage?.pagesProcessed ?? 1,
        documents: [...new Map(result.hits.map((hit) => [hit.citation.documentId, {
          documentId: hit.citation.documentId,
          documentVersionId: hit.citation.documentVersionId ?? null,
          indexGeneration: Number.isInteger(hit.metadata.indexGeneration) ? hit.metadata.indexGeneration : null,
        }])).values()],
        providerTrust: resolveProviderTrust('ollama', config.ollamaUrl),
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      }));
      return { ...result, ...(coverage ? { coverage } : {}) };
    },
    evidence: (result: any, args: any) => ({
      name: 'documentSearch',
      kind: 'documents',
      result,
      ...(result.resolution?.status === 'not_found'
        ? { sourceLimitations: ['No matching authorized active document was resolved; do not substitute an unrelated document.'] }
        : args.mode === 'document' && !result.coverage?.complete
          ? { sourceLimitations: [args.source
            ? `Retrieved ${result.coverage?.includedChunks ?? 0} of ${result.coverage?.expectedChunks ?? 'an unknown number of'} indexed chunks into the answer context. The next bounded page starts at offset ${result.coverage?.nextOffset ?? 0}. Do not report a document-wide count or imply the summary covers the entire document.`
            : 'Whole-document retrieval did not include all indexed chunks. Do not report document-wide counts or imply complete coverage.'] }
          : {}),
    }),
  });
  register({
    id: 'list_documents',
    description: 'List authorized active indexed files for workspace inventory, document resolution, or stored-folder location. Results distinguish the ICN AI TypeGraph collection from the actual DTOS or LOCAL storage provider and persisted folder metadata.',
    schema: builtinToolSchemas.list_documents,
    answerStrategy: 'document-inventory',
    authorize: (_args, context) => scoped(context),
    execute: async (_args, context) => {
      const listed = await deps.typegraph.listDocuments(context.principal.tenantId, context.principal.userId);
      const metadata = await deps.typegraph.getAuthorizedDocumentMetadata(
        listed.documents.map((document) => document.id),
        context.principal.tenantId,
      );
      const byId = new Map(metadata.map((document) => [document.documentId, document]));
      return {
        ...listed,
        documents: listed.documents.map((document) => ({ ...document, ...(byId.get(document.id) ?? {}) })),
      };
    },
    evidence: (result) => ({ name: 'listDocuments', kind: 'structured', result }),
  });
  if (deps.structuredData) {
    register({
      id: 'dataset_discovery',
      progressName: 'datasetDiscovery',
      description: 'List authorized CSV/Excel datasets and their actual sheet columns only when the user asks which structured datasets are available. Do not use this to answer questions about prose, PDF contents, or personnel mentioned in documents.',
      schema: builtinToolSchemas.dataset_discovery,
      answerStrategy: 'dataset-inventory',
      authorize: (_args, context) => scoped(context),
      execute: async ({ documentId }, context) => ({
        datasets: await deps.structuredData!.discoverDatasets(context.principal.tenantId, documentId),
      }),
      evidence: (result) => ({ name: 'datasetDiscovery', kind: 'structured', result }),
    });
    register({
      id: 'structured_data_lookup',
      progressName: 'structuredDataLookup',
      description: 'Search authorized structured rows for an exact cell value.',
      schema: builtinToolSchemas.structured_data_lookup,
      authorize: (_args, context) => scoped(context),
      execute: async ({ value }, context) =>
        (await deps.structuredData!.lookup(value, context.principal.tenantId)) ?? { hits: [] },
      evidence: (result) => ({ name: 'structuredDataLookup', kind: 'structured', result }),
    });
    register({
      id: 'structured_data_analytics',
      progressName: 'structuredDataAnalytics',
      description: 'Run tenant-scoped COUNT, SUM, AVG, MIN, MAX, GROUP_BY or DISTINCT over actual columns from registered CSV/Excel structured rows; use only when an authorized dataset and matching column exist.',
      schema: builtinToolSchemas.structured_data_analytics,
      authorize: (_args, context) => scoped(context),
      execute: async (args, context) =>
        deps.structuredData!.aggregate(args.operation, args.columnName, context.principal.tenantId, {
          ...(args.documentId ? { documentId: args.documentId } : {}),
          ...(args.sheetName ? { sheetName: args.sheetName } : {}),
          ...(args.groupLimit ? { groupLimit: args.groupLimit } : {}),
          ...(context.previousSelection ? { selection: context.previousSelection } : {}),
          filters: args.filters ?? [],
        }),
      evidence: (result) => ({
        name: 'structuredDataAnalytics',
        kind: 'structured',
        classification: 'AGGREGATE',
        result,
        // This tool returns bounded aggregate results, not raw source rows.
        outputSchema: { type: 'object', 'x-sitepilot-security': 'aggregate' },
      }),
    });
    register({
      id: 'structured_row_lookup',
      progressName: 'structuredRowLookup',
      description: 'Find authorized structured rows using bounded schema column filters.',
      schema: builtinToolSchemas.structured_row_lookup,
      answerStrategy: 'structured-rows',
      authorize: (_args, context) => scoped(context),
      execute: async (args, context) =>
        deps.structuredData!.lookupRows(
          args.filters,
          context.principal.tenantId,
          {
            ...(args.documentId ? { documentId: args.documentId } : {}),
            ...(args.sheetName ? { sheetName: args.sheetName } : {}),
          },
          args.limit ?? 10,
        ),
      evidence: (result) => ({ name: 'structuredRowLookup', kind: 'structured', result }),
    });
  }

  async function catalog(principal: AuthPrincipal): Promise<ToolCatalogEntry[]> {
    const custom = (await deps.backendTools?.catalog(principal)) ?? [];
    const builtinCatalog = [...builtin.values()].map(({ id, description, schema }) => ({
      id,
      description,
      input: z.toJSONSchema(schema),
      readOnly: true,
      source: 'RAG',
    }));
    return [...builtinCatalog, ...custom];
  }

  function resolve(id: string, context: ToolExecutionContext, catalogEntry?: ToolCatalogEntry): RegisteredTool | undefined {
    const tool = builtin.get(id);
    if (tool) return tool;
    const entry = catalogEntry ?? context.catalog.find((item) => item.id === id);
    if (!entry || !deps.backendTools) return undefined;
    return {
      id,
      description: entry.description,
      schema: jsonSchema(stripSecurityAnnotations(entry.input)),
      authorize: (_args, current) =>
        scoped(current) && current.catalog.some((item) => item.id === id && item.version === entry.version),
      execute: (args, current) =>
        deps.backendTools!.execute({ id, args }, current.principal, current.signal, undefined, {
          snapshotVersion: entry.version,
          conversationId: deps.executionContext?.conversationId,
          logicalRequestId: deps.executionContext?.logicalRequestId ?? current.requestId,
        }),
      evidence: (result) => ({
        name: id,
        kind: 'tool',
        version: entry.version,
        result,
      }),
    };
  }

  async function execute(selection: PlannedToolSelection, context: ToolExecutionContext) {
    const catalogEntry = context.catalog.find((item) => item.id === selection.id);
    const tool = resolve(selection.id, context, catalogEntry);
    if (!tool) return { status: 'unavailable' as const };
    if (!tool.authorize({}, context)) throw new Error('REGISTERED_TOOL_UNAUTHORIZED');
    const inputSchema = catalogEntry?.input;
    const restoredArgs = context.restore(selection.args, inputSchema);
    const parsed = tool.schema.safeParse(restoredArgs);
    if (!parsed.success) {
      const schema = catalogEntry?.input as
        | { required?: unknown[] }
        | undefined;
      const args = restoredArgs && typeof restoredArgs === 'object'
        ? restoredArgs as Record<string, unknown>
        : {};
      const requiredMissing = Array.isArray(schema?.required)
        ? schema.required.filter((field): field is string => typeof field === 'string' && !(field in args))
        : [];
      const invalidFields = parsed.error.issues.flatMap((issue) => {
        const field = issue.path.filter((part): part is string => typeof part === 'string').join('.');
        return field ? [field] : [];
      });
      return { status: 'invalid' as const, missingFields: [...new Set([...requiredMissing, ...invalidFields])] };
    }
    if (!tool.authorize(parsed.data, context)) throw new Error('REGISTERED_TOOL_UNAUTHORIZED');
    const progressName = tool.progressName ?? tool.id;
    await context.progress?.('tool-start', { toolName: progressName });
    const result = await tool.execute(parsed.data, context);
    const resolution = result && typeof result === 'object' ? (result as any).resolution : undefined;
    if (resolution?.status === 'ambiguous' && Array.isArray(resolution.candidates)) {
      const candidates = resolution.candidates
        .filter((candidate: any) => typeof candidate?.name === 'string')
        .slice(0, 8)
        .map((candidate: any) => `${candidate.name} [document ID ${candidate.id}]${candidate.storageFolder ? ` (${candidate.storageProvider ?? 'storage'} folder: ${candidate.storageFolder})` : ''}`);
      await context.progress?.('tool-finish', { toolName: progressName, status: 'clarification_required' });
      return {
        status: 'invalid' as const,
        missingFields: [`Which document should I use? ${candidates.join('; ')}`],
      };
    }
    await context.progress?.('tool-finish', { toolName: progressName, status: 'completed' });
    return {
      status: 'executed' as const,
      result: {
        ...tool.evidence(result, parsed.data, context),
        input: parsed.data,
        capturedAt: new Date().toISOString(),
        ...(inputSchema ? { inputSchema } : {}),
        ...(catalogEntry?.output ? { outputSchema: catalogEntry.output } : {}),
        ...(context.invocationId ? { invocationId: context.invocationId } : {}),
      },
      toolId: tool.id,
      answerStrategy: tool.answerStrategy,
    };
  }

  return { catalog, execute };
}
