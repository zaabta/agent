import { BadGatewayException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { Agent as UndiciAgent } from 'undici';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { CustomToolError, jsonSchema, resolvedAddressesAllowed, stripSecurityAnnotations, validateCustomToolEndpoint } from './custom-http-tool.js';
import type { ConnectionProfileManager } from './connection-profile-manager.js';
import type { ConnectionCredentialResolver } from './connection-credential-resolver.js';
import { McpClientManager, type McpServerConnection } from './mcp-client-manager.js';
import { backendCallSchema, type BackendToolCall } from './backend-tool.schemas.js';
import { mcpToolId } from './tool-identifiers.js';
import { redactToolArguments } from './tool-redaction.js';
import { CONNECTION_AUTH_STRATEGY, MCP_AUTH_MODE, MCP_TRANSPORT } from './custom-tool.constants.js';

/** MCP-specific network pinning, authorization and execution integration. */
export class BackendMcpTools {
  constructor(
    private readonly prisma: PrismaService | undefined,
    private readonly profiles: ConnectionProfileManager,
    private readonly credentials: ConnectionCredentialResolver,
    private readonly client: McpClientManager,
  ) {}

  private db() {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    return this.prisma as any;
  }

  private async connection(profile: any, principal: AuthPrincipal): Promise<McpServerConnection> {
    if (!profile?.enabled || !profile.mcpServerUrl || profile.mcpTransport !== MCP_TRANSPORT.STREAMABLE_HTTP) throw new CustomToolError('MCP_SERVER_UNAVAILABLE');
    if (new URL(profile.baseUrl).origin !== new URL(profile.mcpServerUrl).origin) throw new CustomToolError('MCP_ORIGIN_MISMATCH');
    const endpoint = await validateCustomToolEndpoint(profile.mcpServerUrl, undefined,
      this.profiles.profileEndpointOptions(profile, profile.mcpServerUrl, principal.tenantId));
    let authorization: string | undefined;
    let credentialSession: any;
    if (profile.mcpAuthMode === MCP_AUTH_MODE.PER_USER) {
      if (!principal.userId || principal.authMethod !== 'jwt' || ![CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH, CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH].includes(profile.authStrategy))
        throw new CustomToolError('MCP_USER_AUTH_REQUIRED');
      credentialSession = await this.db().customToolConnectionCredential.findUnique({
        where: { profileId_name_tenantId_userId: { profileId: profile.id, name: 'per-user', tenantId: principal.tenantId, userId: principal.userId } },
      });
      if (!credentialSession || credentialSession.authStatus !== 'ACTIVE' || credentialSession.authStrategy !== profile.authStrategy)
        throw new CustomToolError('MCP_USER_AUTH_REQUIRED');
      authorization = `Bearer ${await this.credentials.refresh(credentialSession, false, principal.tenantId)}`;
    } else if (profile.mcpAuthMode !== MCP_AUTH_MODE.NONE) throw new CustomToolError('MCP_AUTH_MODE_UNSUPPORTED');

    const fetchPinned: typeof fetch = async (input, init) => {
      const requestUrl = new URL(input instanceof Request ? input.url : String(input));
      if (requestUrl.origin !== endpoint.profile.baseUrl.origin || requestUrl.username || requestUrl.password)
        throw new CustomToolError('MCP_REDIRECT_REJECTED');
      const addresses = await dnsLookup(requestUrl.hostname, { all: true, order: 'verbatim' });
      const approval = endpoint.profile.privateNetworkAccess ? await endpoint.profile.resolvePrivateDestinationApproval?.(requestUrl) : undefined;
      if (!resolvedAddressesAllowed(addresses, { ...endpoint.profile, ...(approval ? { privateDestinationApproval: approval } : {}) }, requestUrl))
        throw new CustomToolError('MCP_DESTINATION_NOT_APPROVED');
      const pinned = addresses[0]!;
      const dispatcher = new UndiciAgent({ connect: { lookup: ((_host: string, options: any, callback: (...args: any[]) => void) => {
        if (options?.all) callback(null, addresses);
        else callback(null, pinned.address, pinned.family);
      }) as any } });
      try {
        const response = await fetch(input, { ...init, redirect: 'error', dispatcher } as RequestInit & { dispatcher: UndiciAgent });
        if (!response.body) { await dispatcher.close(); return response; }
        const reader = response.body.getReader();
        let bytes = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) { controller.close(); await dispatcher.close(); return; }
              bytes += value.byteLength;
              if (bytes > 1_048_576) { await reader.cancel(); controller.error(new Error('MCP_RESPONSE_TOO_LARGE')); await dispatcher.close(); return; }
              controller.enqueue(value);
            } catch (error) { controller.error(error); await dispatcher.close().catch(() => undefined); }
          },
          async cancel(reason) { await reader.cancel(reason); await dispatcher.close(); },
        });
        return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
      } catch (error) { await dispatcher.close().catch(() => undefined); throw error; }
    };
    const authorizationHash = createHash('sha256').update(authorization ?? '').digest('hex').slice(0, 12);
    const endpointHash = createHash('sha256').update(profile.mcpServerUrl).digest('hex').slice(0, 12);
    return {
      key: `${principal.tenantId}:${profile.id}:${principal.userId ?? 'none'}:${credentialSession?.credentialVersion ?? 0}:${authorizationHash}:${endpointHash}`,
      url: new URL(profile.mcpServerUrl), ...(authorization ? { authorization } : {}), fetch: fetchPinned, timeoutMs: 15_000,
    };
  }

  async execute(call: BackendToolCall, principal: AuthPrincipal, parentSignal: AbortSignal | undefined,
    context: { logicalRequestId?: string; conversationId?: string; snapshotVersion?: number }) {
    if (!this.prisma || !principal.userId || principal.authMethod !== 'jwt') return undefined;
    const db = this.db();
    const profiles = await db.customToolConnectionProfile.findMany({ where: { tenantId: principal.tenantId, enabled: true, mcpServerUrl: { not: null } } });
    const match = profiles.flatMap((profile: any) => (Array.isArray(profile.mcpDiscoveredTools) ? profile.mcpDiscoveredTools : [])
      .filter((tool: any) => profile.mcpAllowedTools.includes(tool.name) && mcpToolId(profile.id, tool.name) === call.id)
      .map((tool: any) => ({ profile, tool })))[0];
    if (!match) return undefined;
    const parsed = jsonSchema(stripSecurityAnnotations(match.tool.inputSchema)).safeParse(call.args);
    if (!parsed.success || JSON.stringify(parsed.data).length > 12_000) throw new CustomToolError('MCP_INVALID_ARGUMENTS');
    const started = performance.now();
    const signal = parentSignal ? AbortSignal.any([AbortSignal.timeout(15_000), parentSignal]) : AbortSignal.timeout(15_000);
    let success = false;
    let errorCategory: string | null = null;
    let safeArguments: unknown;
    try {
      signal.throwIfAborted();
      safeArguments = redactToolArguments(parsed.data, '');
      const server = await this.connection(match.profile, principal);
      const result = await this.client.execute(server, match.tool.name, parsed.data as Record<string, unknown>, signal);
      if ((result as any).isError) throw new CustomToolError('MCP_TOOL_ERROR');
      const textContent = Array.isArray((result as any).content)
        ? (result as any).content.filter((item: any) => item.type === 'text').map((item: any) => String(item.text).slice(0, 12000))
        : [];
      success = true;
      return JSON.stringify({ content: textContent, structuredContent: (result as any).structuredContent ?? null }).slice(0, 24000);
    } catch (error) {
      errorCategory = error instanceof CustomToolError ? error.category : 'MCP_EXECUTION_FAILED';
      throw error instanceof CustomToolError ? error : new CustomToolError(errorCategory);
    } finally {
      await db.mcpToolExecution.create({ data: {
        tenantId: principal.tenantId, profileId: match.profile.id, userId: principal.userId, toolName: match.tool.name,
        logicalRequestId: context.logicalRequestId ?? randomUUID(), conversationId: context.conversationId ?? null,
        latencyMs: Math.max(0, Math.round(performance.now() - started)), success, errorCategory,
        arguments: safeArguments ?? null,
      } }).catch(() => undefined);
    }
  }

  async discover(id: string, tenantId: string, principal: AuthPrincipal) {
    const db = this.db();
    const profile = await db.customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!profile?.mcpServerUrl || !profile.enabled) throw new NotFoundException('MCP_SERVER_NOT_FOUND');
    const started = Date.now();
    try {
      const tools = await this.client.discover(await this.connection(profile, principal));
      const normalized = tools.slice(0, 200).flatMap((tool: any) => {
        try {
          const inputSchema = stripSecurityAnnotations(tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false });
          jsonSchema(inputSchema);
          return [{ name: String(tool.name).slice(0, 128), description: String(tool.description ?? '').slice(0, 500), inputSchema }];
        } catch { return []; }
      });
      const updated = await db.customToolConnectionProfile.update({
        where: { tenantId_id: { tenantId, id } },
        data: { mcpDiscoveredTools: normalized, mcpAllowedTools: profile.mcpAllowedTools.filter((name: string) => normalized.some((tool: any) => tool.name === name)), mcpConnectionStatus: 'CONNECTED', mcpLastDiscoveryAt: new Date() },
      });
      await db.auditLog.create({ data: { tenantId, userId: principal.userId, action: 'MCP_TOOLS_DISCOVERED', details: { profileId: id, count: normalized.length, durationMs: Date.now() - started } } }).catch(() => undefined);
      return this.profiles.publicConnectionProfile(updated);
    } catch {
      await db.customToolConnectionProfile.update({ where: { tenantId_id: { tenantId, id } }, data: { mcpConnectionStatus: 'ERROR' } }).catch(() => undefined);
      await db.auditLog.create({ data: { tenantId, userId: principal.userId, action: 'MCP_DISCOVERY_FAILED', details: { profileId: id, durationMs: Date.now() - started } } }).catch(() => undefined);
      throw new BadGatewayException('MCP_DISCOVERY_FAILED');
    }
  }

  async testConnection(id: string, tenantId: string, principal: AuthPrincipal) {
    const profile = await this.db().customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!profile?.mcpServerUrl || !profile.enabled) throw new NotFoundException('MCP_SERVER_NOT_FOUND');
    const started = Date.now();
    let healthy = false;
    try { healthy = await this.client.health(await this.connection(profile, principal)); } catch { healthy = false; }
    await this.db().customToolConnectionProfile.update({ where: { tenantId_id: { tenantId, id } }, data: { mcpConnectionStatus: healthy ? 'CONNECTED' : 'ERROR' } });
    await this.db().auditLog.create({ data: { tenantId, userId: principal.userId, action: 'MCP_CONNECTION_TESTED', details: { profileId: id, healthy, durationMs: Date.now() - started } } }).catch(() => undefined);
    return { healthy, status: healthy ? 'CONNECTED' : 'ERROR' };
  }

  listExecutions(id: string, tenantId: string) {
    return this.db().mcpToolExecution.findMany({ where: { tenantId, profileId: id }, orderBy: { createdAt: 'desc' }, take: 100,
      select: { userId: true, toolName: true, logicalRequestId: true, conversationId: true, latencyMs: true, success: true, errorCategory: true, createdAt: true } });
  }
}
