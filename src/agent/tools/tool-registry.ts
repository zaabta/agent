import { z } from 'zod';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { StructuredDataService } from '../../documents/structured-data.service.js';
import type { TypegraphService } from '../../scripts/deploy-typegraph.js';
import type { BackendTools } from './backend-tools.js';
import type { StructuredSelection } from '../conversation/structured-selection.js';
import { mergeRetrievalEvidence } from '../graph/retrieval-policy.js';
import { jsonSchema, stripSecurityAnnotations } from './custom-http-tool.js';

export const rowFilterSchema = z.object({
  columnName: z.string().min(1).max(250),
  operator: z.enum(['EQ', 'CONTAINS', 'GT', 'GTE', 'LT', 'LTE']),
  value: z.string().max(1000),
});

export const builtinToolSchemas = {
  document_search: z.object({
    query: z.string().min(2).max(600),
    source: z.string().min(1).max(500).optional(),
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
          args: { query: step.query ?? message, ...(step.source ? { source: step.source } : {}) },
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
    description: 'Search authorized document content with existing RAG.',
    schema: builtinToolSchemas.document_search,
    authorize: (_args, context) => scoped(context),
    execute: async ({ query, source }, context) => {
      const result = await deps.typegraph.searchDocuments(
        source ? `${query} ${source}` : query,
        source ? 64 : 8,
        context.principal.tenantId,
        context.principal.userId,
        context.signal,
      );
      if (source) {
        const requested = source.trim().toLocaleLowerCase();
        result.hits = result.hits.filter(
          (hit) => hit.citation.filename.trim().toLocaleLowerCase() === requested,
        );
      }
      result.hits = mergeRetrievalEvidence(
        [result.hits],
        8,
        Math.max(2000, Math.min(18000, Math.round(context.maxContextChars * 0.6))),
      );
      return result;
    },
    evidence: (result: any, args: any) => ({
      name: 'documentSearch',
      kind: 'documents',
      result,
      ...(args.source && result.hits.length === 0
        ? { sourceLimitations: ['The specifically requested file returned no relevant authorized evidence; do not substitute another source.'] }
        : {}),
    }),
  });
  register({
    id: 'list_documents',
    description: 'List files only when the user requests workspace inventory.',
    schema: builtinToolSchemas.list_documents,
    answerStrategy: 'document-inventory',
    authorize: (_args, context) => scoped(context),
    execute: (_args, context) =>
      deps.typegraph.listDocuments(context.principal.tenantId, context.principal.userId),
    evidence: (result) => ({ name: 'listDocuments', kind: 'structured', result }),
  });
  if (deps.structuredData) {
    register({
      id: 'dataset_discovery',
      progressName: 'datasetDiscovery',
      description: 'Discover authorized CSV/Excel datasets and actual columns.',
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
      description: 'Tenant scoped COUNT, SUM, AVG, MIN, MAX, GROUP_BY or DISTINCT over actual columns.',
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

  function resolve(id: string, context: ToolExecutionContext): RegisteredTool | undefined {
    const tool = builtin.get(id);
    if (tool) return tool;
    const entry = context.catalog.find((item) => item.id === id);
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
    const tool = resolve(selection.id, context);
    if (!tool) return { status: 'unavailable' as const };
    if (!tool.authorize({}, context)) throw new Error('REGISTERED_TOOL_UNAUTHORIZED');
    const inputSchema = context.catalog.find((item) => item.id === selection.id)?.input;
    const restoredArgs = context.restore(selection.args, inputSchema);
    const parsed = tool.schema.safeParse(restoredArgs);
    if (!parsed.success) {
      const schema = context.catalog.find((item) => item.id === selection.id)?.input as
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
    await context.progress?.('tool-finish', { toolName: progressName, status: 'completed' });
    return {
      status: 'executed' as const,
      result: {
        ...tool.evidence(result, parsed.data, context),
        input: parsed.data,
        capturedAt: new Date().toISOString(),
        ...(inputSchema ? { inputSchema } : {}),
        ...(context.catalog.find((entry) => entry.id === tool.id)?.output
          ? { outputSchema: context.catalog.find((entry) => entry.id === tool.id)?.output }
          : {}),
        ...(context.invocationId ? { invocationId: context.invocationId } : {}),
      },
      toolId: tool.id,
      answerStrategy: tool.answerStrategy,
    };
  }

  return { catalog, execute };
}
