import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { decryptCredential } from '../../llm-admin/provider-credentials.js';
import { classifyCustomToolFailure, CustomToolError, customToolEndpoint, executeHttpTool } from './custom-http-tool.js';
import type { ConnectionProfileManager } from './connection-profile-manager.js';
import type { ConnectionCredentialResolver } from './connection-credential-resolver.js';
import type { BackendToolCatalog } from './backend-tool-catalog.js';
import type { BackendMcpTools } from './backend-mcp-tools.js';
import { backendCallSchema } from './backend-tool.schemas.js';
import { customToolIdFromCall, isMcpToolCallId } from './tool-identifiers.js';
import { redactToolArguments } from './tool-redaction.js';
import { CONNECTION_AUTH_STRATEGY, TOOL_AUTH_SCOPE } from './custom-tool.constants.js';
import { CUSTOM_TOOL_UUID_PATTERN } from './custom-tool-definition.js';
import { customToolCallId } from './tool-identifiers.js';

export async function retryTransientCustomGet<T>(request: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await request(); }
    catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (!classifyCustomToolFailure(error)?.retryableGet || attempt >= 2) throw error;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, 100 * (attempt + 1));
        const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('CANCELLED')); };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

export class BackendToolExecutor {
  constructor(
    private readonly prisma: PrismaService | undefined,
    private readonly profiles: ConnectionProfileManager,
    private readonly credentials: ConnectionCredentialResolver,
    private readonly catalog: BackendToolCatalog,
    private readonly mcp: BackendMcpTools,
  ) {}

  async execute(call: z.infer<typeof backendCallSchema>, principal: AuthPrincipal, parentSignal?: AbortSignal,
    onStart?: () => Promise<void>, context: {
      logicalRequestId?: string; conversationId?: string; snapshotVersion?: number; isTest?: boolean; allowDisabled?: boolean;
      onSchemaValidation?: (outcome: 'valid' | 'invalid') => void;
    } = {}): Promise<unknown> {
    if (isMcpToolCallId(call.id)) return this.mcp.execute(call, principal, parentSignal, context);
    const tool = this.catalog.get(call.id);
    if (tool) {
      if (!tool.authorize(principal)) return undefined;
      context.onSchemaValidation?.(tool.validateArgs(call.args) ? 'valid' : 'invalid');
      const timeout = AbortSignal.timeout(15_000);
      const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
      signal.throwIfAborted();
      if (JSON.stringify(call.args).length > 4000) throw new Error('BACKEND_TOOL_ARGUMENTS_TOO_LARGE');
      await onStart?.();
      signal.throwIfAborted();
      const output = await Promise.race([tool.execute(call.args, principal, signal),
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
      return z.string().min(1).max(8000).parse(output);
    }
    const toolId = customToolIdFromCall(call.id);
    if (!toolId || !this.prisma || !principal.userId || principal.authMethod !== 'jwt') return undefined;
    const db = this.prisma as any;
    const row = await db.customTool.findUnique({ where: { id: toolId }, include: { authSecret: true, connectionCredential: true } });
    if (!row || row.archivedAt || (!row.enabled && !context.allowDisabled)) return undefined;
    const authScope = this.catalog.authScope(row);
    if (row.connectionCredentialId && !row.allowedUserIds?.includes(principal.userId)) throw new CustomToolError('TOOL_ACCESS_DENIED');
    if (context.snapshotVersion !== undefined && row.configurationVersion !== context.snapshotVersion) throw new CustomToolError('TOOL_CONFIGURATION_CHANGED');
    const target = row.endpointUrl ? customToolEndpoint(row.endpointUrl)
      : { profile: await this.profiles.resolveConnectionProfile(row.connectionProfile, principal.tenantId), path: row.path };
    if (!target.profile) throw new CustomToolError('CONNECTION_PROFILE_UNAVAILABLE');
    const { profile, path } = target;
    const timeout = AbortSignal.timeout(row.timeoutMs);
    const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
    signal.throwIfAborted();
    if (JSON.stringify(call.args).length > 12_000) throw new CustomToolError('INVALID_ARGUMENTS');
    await onStart?.();
    const started = performance.now();
    let success = false;
    let errorCategory: string | null = null;
    let credential = '';
    let credentialSession: any = null;
    let safeArguments: unknown;
    try {
      const headers: Record<string, string> = {};
      if (authScope === TOOL_AUTH_SCOPE.PER_USER) {
        if (row.connectionCredentialId || row.authSecretId || row.authHeaderName) throw new CustomToolError('AUTH_SCOPE_CONFIGURATION_MISMATCH');
        const profileRecord = await db.customToolConnectionProfile.findUnique({
          where: { tenantId_id: { tenantId: principal.tenantId, id: row.connectionProfile } }, select: { enabled: true, authStrategy: true },
        });
        if (!profileRecord?.enabled || ![CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH, CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH].includes(profileRecord.authStrategy))
          throw new CustomToolError('PER_USER_AUTH_UNAVAILABLE');
        credentialSession = await db.customToolConnectionCredential.findUnique({
          where: { profileId_name_tenantId_userId: { profileId: row.connectionProfile, name: 'per-user', tenantId: principal.tenantId, userId: principal.userId } },
        });
        if (!credentialSession || credentialSession.authStrategy !== profileRecord.authStrategy || credentialSession.authStatus !== 'ACTIVE')
          throw new CustomToolError('PER_USER_CREDENTIAL_REQUIRED');
        credential = await this.credentials.refresh(credentialSession, false, principal.tenantId);
        headers.authorization = `Bearer ${credential}`;
      } else if (authScope === TOOL_AUTH_SCOPE.SHARED && row.connectionCredentialId) {
        const session = row.connectionCredential;
        if (!session || session.authStrategy !== CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH || session.authStatus !== 'ACTIVE')
          throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
        credentialSession = session;
        credential = await this.credentials.refresh(session, false, principal.tenantId);
        headers.authorization = `Bearer ${credential}`;
      } else if (authScope === TOOL_AUTH_SCOPE.SHARED && row.authHeaderName) {
        if (!row.authSecret) throw new CustomToolError('AUTH_SECRET_UNAVAILABLE');
        credential = decryptCredential(row.authSecret);
        headers[row.authHeaderName] = (row.authPrefix ?? '') + credential;
      } else if (authScope === TOOL_AUTH_SCOPE.NONE && (row.authSecretId || row.connectionCredentialId || row.authHeaderName))
        throw new CustomToolError('AUTH_SCOPE_CONFIGURATION_MISMATCH');
      const request = () => executeHttpTool({ profile, path, queryMappings: row.queryMappings as Record<string, string>,
        inputSchema: row.inputSchema, outputSchema: row.outputSchema, args: call.args, headers,
        timeoutMs: row.timeoutMs, maxResponseBytes: row.maxResponseBytes, signal,
        onInputValidation: context.onSchemaValidation,
        onValidatedArgs: (args) => { safeArguments = redactToolArguments(args, credential); },
      });
      let result;
      try { result = await retryTransientCustomGet(request, signal); }
      catch (error) {
        if (!credentialSession || !(error instanceof CustomToolError) || error.statusCode !== 401) throw error;
        credential = await this.credentials.refresh(credentialSession, true, principal.tenantId);
        headers.authorization = `Bearer ${credential}`;
        try { result = await retryTransientCustomGet(request, signal); }
        catch (retryError) {
          if (retryError instanceof CustomToolError && retryError.statusCode === 401) throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED', 401);
          throw retryError;
        }
      }
      success = true;
      return this.redactCredential(result.output, credential);
    } catch (error) {
      errorCategory = error instanceof CustomToolError ? error.category : 'EXECUTION_ERROR';
      throw error;
    } finally {
      await db.customToolExecution.create({ data: {
        toolId: row.id, toolVersion: row.configurationVersion, logicalRequestId: context.logicalRequestId ?? randomUUID(),
        conversationId: context.conversationId ?? null, userId: principal.userId,
        latencyMs: Math.max(0, Math.round(performance.now() - started)), success, errorCategory,
        arguments: safeArguments, isTest: context.isTest ?? false,
      } }).catch((error: unknown) => console.warn(JSON.stringify({ event: 'custom_tool_execution_log_failed', errorType: error instanceof Error ? error.name : 'unknown' })));
    }
  }

  async testCustomTool(id: string, sampleInput: unknown, userId: string, tenantId: string) {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    if (!CUSTOM_TOOL_UUID_PATTERN.test(id)) throw new NotFoundException('CUSTOM_TOOL_NOT_FOUND');
    const row = await (this.prisma as any).customTool.findFirst({ where: { id, archivedAt: null } });
    if (!row) throw new NotFoundException('CUSTOM_TOOL_NOT_FOUND');
    const started = performance.now();
    try {
      const output = await this.execute(
        { id: customToolCallId(row.id), args: sampleInput as Record<string, unknown> },
        { userId, tenantId, authMethod: 'jwt' },
        undefined,
        undefined,
        { snapshotVersion: row.configurationVersion, isTest: true, allowDisabled: true },
      );
      return {
        success: true,
        durationMs: Math.round(performance.now() - started),
        errorCategory: null,
        sampleOutput: sanitizeSample(output),
      };
    } catch (error) {
      return {
        success: false,
        durationMs: Math.round(performance.now() - started),
        errorCategory: error instanceof CustomToolError ? error.category : 'EXECUTION_ERROR',
      };
    }
  }

  private redactCredential(value: any, credential: string): any {
    if (!credential) return value;
    if (typeof value === 'string') return value.split(credential).join('[redacted]');
    if (Array.isArray(value)) return value.map((item) => this.redactCredential(item, credential));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, this.redactCredential(child, credential)]));
    return value;
  }
}

function sanitizeSample(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeSample(item, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).slice(0, 100).map(([key, child]) => [
      key,
      /(secret|token|password|authorization|cookie|api[_-]?key)/i.test(key)
        ? '[redacted]'
        : sanitizeSample(child, depth + 1),
    ]));
  if (typeof value === 'string' && value.length > 1000) return value.slice(0, 1000) + '…';
  return value;
}
