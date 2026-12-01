import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { McpServer, OAuthError, OAuthErrorCode, createMcpHandler, type AuthInfo, type AuthorizationServerMetadata } from '@modelcontextprotocol/server';
import { hostHeaderValidation, originValidation, requireBearerAuth } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { PrismaService } from '../prisma/prisma.service.js';
import { TypegraphService } from '../typegraph/typegraph.service.js';
import { StructuredDataService } from '../documents/structured-data.service.js';
import { BackendTools } from '../agent/tools/backend-tools.js';
import { createAgentToolRegistry } from '../agent/tools/tool-registry.js';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { jsonSchema, stripSecurityAnnotations } from '../agent/tools/custom-http-tool.js';

type IncomingSettings = {
  tenantId: string;
  enabled: boolean;
  maskPersonalData: boolean;
  maskFields: string[];
  maxResponseBytes: number;
  rateLimitPerMinute: number;
};
type Exposure = { toolId: string; enabled: boolean; readOnly: boolean; sensitivity: string; maskFields: string[] };
const TOKEN_TTL_SECONDS = 3600;
const TOOL_TIMEOUT_MS = 15_000;
const SENSITIVITIES = new Set(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'PERSONAL']);

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const publicEmail = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const phone = /(?<!\w)(?:\+?\d[\d ()-]{7,}\d)(?!\w)/g;

export function maskMcpData(value: unknown, fields: string[], maskPersonalData: boolean): unknown {
  const sensitiveKeys = new Set(['password', 'passwd', 'secret', 'token', 'access_token', 'refresh_token', 'authorization', 'credential', ...fields.map((field) => field.trim().toLocaleLowerCase()).filter(Boolean)]);
  const visit = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(visit);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, item]) =>
      sensitiveKeys.has(key.toLocaleLowerCase()) ? [key, '[REDACTED]'] : [key, visit(item)]));
    if (typeof input === 'string' && maskPersonalData)
      return input.replace(publicEmail, '[EMAIL]').replace(phone, '[PHONE]');
    return input;
  };
  return visit(value);
}

@Injectable()
export class McpServerService implements OnModuleDestroy {
  private readonly registry;
  private readonly handler;
  private readonly nodeHandler;
  private readonly limits = new Map<string, { startedAt: number; count: number }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TypegraphService) typegraph: TypegraphService,
    @Inject(StructuredDataService) structuredData: StructuredDataService,
    @Inject(BackendTools) private readonly backendTools: BackendTools,
  ) {
    this.registry = createAgentToolRegistry({ typegraph, structuredData, backendTools });
    this.handler = createMcpHandler((requestContext) => this.createMcpServer(requestContext.authInfo, requestContext.requestInfo?.headers.get('x-request-id') ?? undefined), {
      legacy: 'stateless',
      onerror: (error) => console.error('MCP request failed', error.message),
    });
    this.nodeHandler = toNodeHandler(this.handler);
  }

  async onModuleDestroy() { await this.handler.close(); }

  async isEnabled(tenantId = process.env.COMPANY_WORKSPACE_ID ?? '') {
    if (!tenantId) return false;
    const settings = await this.settings(tenantId);
    return settings.enabled && Boolean(this.publicServerUrl());
  }

  publicServerUrl(): URL | null {
    const value = process.env.MCP_PUBLIC_URL?.trim();
    if (!value) return process.env.NODE_ENV === 'production' ? null : new URL(`http://localhost:${process.env.PORT ?? '3220'}/mcp`);
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
      if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') return null;
      return url;
    } catch { return null; }
  }

  async oauthMetadata(): Promise<AuthorizationServerMetadata> {
    const mcpUrl = this.publicServerUrl();
    if (!mcpUrl) throw new ServiceUnavailableException('MCP_PUBLIC_URL_MUST_BE_CONFIGURED');
    const issuer = process.env.MCP_OAUTH_ISSUER_URL?.trim() || mcpUrl.origin;
    let issuerUrl: URL;
    try { issuerUrl = new URL(issuer); } catch { throw new ServiceUnavailableException('INVALID_MCP_OAUTH_ISSUER_URL'); }
    if (issuerUrl.origin !== mcpUrl.origin || issuerUrl.pathname !== '/' || issuerUrl.search || issuerUrl.hash || (process.env.NODE_ENV === 'production' && issuerUrl.protocol !== 'https:'))
      throw new ServiceUnavailableException('MCP_OAUTH_ISSUER_MUST_MATCH_PUBLIC_ORIGIN');
    const metadata: AuthorizationServerMetadata = {
      issuer,
      token_endpoint: new URL('/api/mcp/oauth/token', issuer).toString(),
      grant_types_supported: ['client_credentials'],
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
      scopes_supported: ['mcp'],
    } as AuthorizationServerMetadata;
    return metadata;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const tokenHash = hash(token);
    const row = await this.prisma.mcpOAuthToken.findUnique({ where: { tokenHash }, include: { client: true } });
    const valid = row && !row.revokedAt && row.expiresAt > new Date() && !row.client.revokedAt;
    if (!valid) {
      await this.audit(null, null, 'mcp.server.auth_denied', { decision: 'DENY', reason: 'INVALID_TOKEN' });
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired access token');
    }
    const [user, membership, enabled] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: row.userId }, select: { disabledAt: true } }),
      this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId: row.tenantId, userId: row.userId } }, select: { userId: true } }),
      this.isEnabled(row.tenantId),
    ]);
    if (!enabled || !user || user.disabledAt || !membership) {
      await this.audit(row.tenantId, row.userId, 'mcp.server.auth_denied', { clientId: row.clientId, decision: 'DENY', reason: 'CLIENT_OR_USER_REVOKED' });
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired access token');
    }
    await this.audit(row.tenantId, row.userId, 'mcp.server.auth_allowed', { clientId: row.clientId, decision: 'ALLOW' });
    return {
      token,
      clientId: row.clientId,
      scopes: ['mcp'],
      expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
      resource: this.publicServerUrl() ?? undefined,
      extra: { userId: row.userId, tenantId: row.tenantId, clientId: row.clientId },
    };
  }

  bearerMiddleware() {
    const resource = this.publicServerUrl();
    if (!resource) return (_req: Request, res: Response) => { res.status(404).end(); };
    const resourceMetadataUrl = new URL(`/.well-known/oauth-protected-resource${resource.pathname}`, resource.origin).toString();
    const middleware = requireBearerAuth({ verifier: this, requiredScopes: ['mcp'], resourceMetadataUrl, expectedResource: resource });
    const hostGuard = hostHeaderValidation([resource.hostname]);
    const originGuard = originValidation([resource.hostname]);
    return (req: Request, res: Response, next: NextFunction) => {
      res.once('finish', () => {
        if (res.statusCode !== 403 && !(res.statusCode === 401 && !req.headers.authorization) && res.statusCode !== 429) return;
        const authInfo = (req as Request & { auth?: AuthInfo }).auth;
        const extra = authInfo?.extra as { tenantId?: string; userId?: string } | undefined;
        void this.audit(extra?.tenantId ?? null, extra?.userId ?? null, 'mcp.server.auth_denied', {
          clientId: authInfo?.clientId ?? null, decision: 'DENY', status: res.statusCode,
        }, req.ip || req.socket.remoteAddress || undefined).catch(() => undefined);
      });
      hostGuard(req, res, (hostError?: unknown) => {
        if (hostError) return next(hostError);
        originGuard(req, res, (originError?: unknown) => {
          if (originError) return next(originError);
          this.authorizeHttpRequest(req, res, next, middleware);
        });
      });
    };
  }

  private authorizeHttpRequest(req: Request, res: Response, next: NextFunction, middleware: ReturnType<typeof requireBearerAuth>) {
      void this.isEnabled().then((enabled) => {
        if (!enabled) return res.status(404).end();
        if (!this.allow(`http:${req.ip || req.socket.remoteAddress || 'unknown'}`, 120)) return res.status(429).end();
        return middleware(req, res, next);
      }).catch(next);
  }

  async handle(req: Request, res: Response) {
    await this.nodeHandler(req, res, req.body);
  }

  async settings(tenantId: string): Promise<IncomingSettings> {
    const row = await this.prisma.mcpServerSettings.findUnique({ where: { tenantId } });
    return row ?? { tenantId, enabled: false, maskPersonalData: true, maskFields: [], maxResponseBytes: 262144, rateLimitPerMinute: 60 };
  }

  async updateSettings(tenantId: string, userId: string, input: Partial<IncomingSettings>) {
    if (input.enabled && !this.publicServerUrl()) throw new ServiceUnavailableException('MCP_PUBLIC_URL_MUST_BE_CONFIGURED');
    if (input.enabled) await this.oauthMetadata();
    const settings = await this.prisma.mcpServerSettings.upsert({
      where: { tenantId },
      create: { tenantId, updatedBy: userId, ...this.validSettings(input) },
      update: { updatedBy: userId, ...this.validSettings(input) },
    });
    await this.audit(tenantId, userId, 'mcp.server.settings_updated', { enabled: settings.enabled });
    return { ...settings, endpoint: this.publicServerUrl()?.toString() ?? null };
  }

  async toolPolicies(principal: AuthPrincipal) {
    const catalog = (await this.registry.catalog(principal)).filter((tool) => !tool.id.startsWith('mcp_') && tool.readOnly === true);
    const rows = await this.prisma.mcpToolExposure.findMany({ where: { tenantId: principal.tenantId } });
    const byId = new Map(rows.map((row) => [row.toolId, row]));
    return catalog.map((tool) => ({
      id: tool.id,
      source: tool.source ?? 'NATIVE',
      description: tool.description,
      inputSchema: tool.input,
      enabled: byId.get(tool.id)?.enabled ?? false,
      readOnly: byId.get(tool.id)?.readOnly ?? false,
      sensitivity: byId.get(tool.id)?.sensitivity ?? 'CONFIDENTIAL',
      maskFields: byId.get(tool.id)?.maskFields ?? [],
    }));
  }

  async updateToolPolicy(principal: AuthPrincipal, toolId: string, input: Exposure) {
    const tool = (await this.registry.catalog(principal)).find((item) => item.id === toolId && !item.id.startsWith('mcp_'));
    if (!tool) throw new NotFoundException('MCP_TOOL_NOT_FOUND');
    if (!SENSITIVITIES.has(input.sensitivity)) throw new BadRequestException('INVALID_MCP_SENSITIVITY');
    const row = await this.prisma.mcpToolExposure.upsert({
      where: { tenantId_toolId: { tenantId: principal.tenantId, toolId } },
      create: { tenantId: principal.tenantId, toolId, enabled: input.enabled, readOnly: input.readOnly, sensitivity: input.sensitivity, maskFields: input.maskFields, updatedBy: principal.userId },
      update: { enabled: input.enabled, readOnly: input.readOnly, sensitivity: input.sensitivity, maskFields: input.maskFields, updatedBy: principal.userId },
    });
    await this.audit(principal.tenantId, principal.userId, 'mcp.server.tool_policy_updated', { toolId, enabled: row.enabled, readOnly: row.readOnly, sensitivity: row.sensitivity });
    return { id: tool.id, source: tool.source ?? 'NATIVE', description: tool.description, inputSchema: tool.input,
      enabled: row.enabled, readOnly: row.readOnly, sensitivity: row.sensitivity, maskFields: row.maskFields };
  }

  async createClient(principal: AuthPrincipal, name: string, allowedTools?: string[]) {
    const clientId = `icn_${randomBytes(18).toString('base64url')}`;
    const clientSecret = randomBytes(32).toString('base64url');
    if (name.trim().length < 1 || name.trim().length > 120) throw new BadRequestException('INVALID_CLIENT_NAME');
    if (allowedTools !== undefined) await this.validateAllowedTools(principal, allowedTools);
    const client = await this.prisma.mcpOAuthClient.create({ data: { tenantId: principal.tenantId, userId: principal.userId, clientId, name: name.trim(), secretHash: hash(clientSecret), ...(allowedTools !== undefined ? { allowedTools } : {}) } });
    await this.audit(principal.tenantId, principal.userId, 'mcp.server.client_created', { clientId, name: client.name });
    return { clientId: client.clientId, clientSecret };
  }

  async clients(tenantId: string) {
    const rows = await this.prisma.mcpOAuthClient.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true, clientId: true, userId: true, name: true, allowedTools: true, createdAt: true, revokedAt: true, _count: { select: { tokens: { where: { revokedAt: null, expiresAt: { gt: new Date() } } } } } } });
    return rows.map(({ _count, ...row }) => ({ ...row, activeSessions: _count.tokens }));
  }

  async updateClientTools(principal: AuthPrincipal, id: string, allowedTools: string[]) {
    const current = await this.prisma.mcpOAuthClient.findFirst({ where: { id, tenantId: principal.tenantId, revokedAt: null }, select: { allowedTools: true } });
    if (!current) throw new NotFoundException('MCP_CLIENT_NOT_FOUND');
    const existing = Array.isArray(current.allowedTools) ? current.allowedTools.filter((item): item is string => typeof item === 'string') : [];
    await this.validateAllowedTools(principal, allowedTools, existing);
    const result = await this.prisma.mcpOAuthClient.updateMany({ where: { id, tenantId: principal.tenantId, revokedAt: null }, data: { allowedTools } });
    if (!result.count) throw new NotFoundException('MCP_CLIENT_NOT_FOUND');
    await this.audit(principal.tenantId, principal.userId, 'mcp.server.client_permissions_updated', { clientRecordId: id, allowedTools });
    return { id, allowedTools };
  }

  private async validateAllowedTools(principal: AuthPrincipal, allowedTools: string[], existingAllowedTools: string[] = []) {
    if (!Array.isArray(allowedTools) || allowedTools.length > 200 || allowedTools.some((id) => typeof id !== 'string' || id.length > 160)) throw new BadRequestException('INVALID_MCP_CLIENT_TOOLS');
    const enabled = new Set([...(await this.toolPolicies(principal)).filter((tool) => tool.enabled && tool.readOnly).map((tool) => tool.id), ...existingAllowedTools]);
    if (allowedTools.some((id) => !enabled.has(id))) throw new BadRequestException('MCP_CLIENT_TOOL_NOT_EXPOSED');
  }

  sessions(tenantId: string) {
    return this.prisma.mcpOAuthToken.findMany({
      where: { tenantId, revokedAt: null, expiresAt: { gt: new Date() }, client: { revokedAt: null } },
      orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, clientId: true, userId: true, createdAt: true, expiresAt: true },
    });
  }

  async revokeSession(tenantId: string, userId: string, id: string) {
    const result = await this.prisma.mcpOAuthToken.updateMany({ where: { id, tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!result.count) return { revoked: false };
    await this.audit(tenantId, userId, 'mcp.server.session_revoked', { sessionId: id, decision: 'ALLOW' });
    return { revoked: true };
  }

  async revokeClient(tenantId: string, userId: string, id: string) {
    const result = await this.prisma.mcpOAuthClient.updateMany({ where: { id, tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!result.count) return { revoked: false };
    await this.audit(tenantId, userId, 'mcp.server.client_revoked', { clientRecordId: id });
    return { revoked: true };
  }

  async issueToken(request: Request) {
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    if (!this.allow(`token:${ip}`, 20)) return { status: 429, body: { error: 'temporarily_unavailable' } };
    const basic = request.headers.authorization?.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i)?.[1];
    let clientId = '';
    let clientSecret = '';
    try {
      const decoded = Buffer.from(basic ?? '', 'base64').toString('utf8');
      const split = decoded.indexOf(':');
      if (split > 0) {
        clientId = decodeURIComponent(decoded.slice(0, split).replace(/\+/g, ' '));
        clientSecret = decodeURIComponent(decoded.slice(split + 1).replace(/\+/g, ' '));
      }
    } catch { /* Return the same generic OAuth error as for every invalid client. */ }
    const body = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : {};
    const grantType = body.grant_type;
    const scope = typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean) : ['mcp'];
    const client = clientId ? await this.prisma.mcpOAuthClient.findUnique({ where: { clientId } }) : null;
    const candidateHash = hash(clientSecret);
    const matches = client && clientSecret && timingSafeEqual(Buffer.from(candidateHash), Buffer.from(client.secretHash));
    if (grantType !== 'client_credentials' || scope.some((item) => item !== 'mcp') || !matches || client?.revokedAt) {
      await this.audit(client?.tenantId ?? null, client?.userId ?? null, 'mcp.server.token_denied', { clientId: client?.clientId ?? null, decision: 'DENY' }, ip);
      const error = grantType !== 'client_credentials' ? 'unsupported_grant_type' : scope.some((item) => item !== 'mcp') ? 'invalid_scope' : 'invalid_client';
      return { status: 400, body: { error } };
    }
    const enabled = await this.isEnabled(client.tenantId);
    if (!enabled) {
      await this.audit(client.tenantId, client.userId, 'mcp.server.token_denied', { clientId, decision: 'DENY', reason: 'SERVER_DISABLED' }, ip);
      return { status: 400, body: { error: 'invalid_client' } };
    }
    const accessToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + TOKEN_TTL_SECONDS * 1000);
    await this.prisma.mcpOAuthToken.create({ data: { tokenHash: hash(accessToken), clientId, tenantId: client.tenantId, userId: client.userId, expiresAt } });
    await this.audit(client.tenantId, client.userId, 'mcp.server.token_issued', { clientId, decision: 'ALLOW', expiresAt: expiresAt.toISOString() }, ip);
    return { status: 200, body: { access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_TTL_SECONDS, scope: 'mcp' } };
  }

  async logs(tenantId: string) {
    return this.prisma.auditLog.findMany({
      where: { tenantId, action: { startsWith: 'mcp.server.' } }, orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, userId: true, action: true, ipAddress: true, details: true, createdAt: true },
    });
  }

  async searchLogs(tenantId: string, filters: { page: number; pageSize: number; from?: Date; to?: Date; clientId?: string; toolId?: string; status?: 'SUCCESS' | 'FAILED' | 'DENIED' }) {
    const and: Prisma.AuditLogWhereInput[] = [];
    if (filters.clientId) and.push({ details: { path: ['clientId'], equals: filters.clientId } });
    if (filters.toolId) and.push({ details: { path: ['toolName'], equals: filters.toolId } });
    if (filters.status === 'SUCCESS' || filters.status === 'FAILED') and.push({ details: { path: ['status'], equals: filters.status } });
    if (filters.status === 'DENIED') and.push({ OR: [{ action: { contains: 'auth_denied' } }, { details: { path: ['decision'], equals: 'DENY' } }] });
    const where: Prisma.AuditLogWhereInput = {
      tenantId, action: { startsWith: 'mcp.server.' },
      ...(filters.from || filters.to ? { createdAt: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) } } : {}),
      ...(and.length ? { AND: and } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (filters.page - 1) * filters.pageSize, take: filters.pageSize,
        select: { id: true, userId: true, action: true, details: true, createdAt: true, user: { select: { username: true } } } }),
    ]);
    const details = rows.map((row) => row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details as Record<string, unknown> : {});
    const clientIds = [...new Set(details.map((item) => item.clientId).filter((id): id is string => typeof id === 'string'))];
    const clients = clientIds.length ? await this.prisma.mcpOAuthClient.findMany({ where: { tenantId, clientId: { in: clientIds } }, select: { clientId: true, name: true } }) : [];
    const clientNames = new Map(clients.map((client) => [client.clientId, client.name]));
    return { page: filters.page, pageSize: filters.pageSize, total, totalPages: Math.ceil(total / filters.pageSize), items: rows.map((row, index) => {
      const item = details[index];
      return { id: row.id, clientId: typeof item.clientId === 'string' ? item.clientId : null, clientName: typeof item.clientId === 'string' ? clientNames.get(item.clientId) ?? item.clientId : null,
        userId: row.userId, userName: row.user?.username ?? null, toolId: typeof item.toolName === 'string' ? item.toolName : null,
        timestamp: row.createdAt, durationMs: typeof item.durationMs === 'number' ? item.durationMs : null,
        status: item.decision === 'DENY' ? 'DENIED' : typeof item.status === 'string' ? item.status : 'DENIED', dataMasked: item.dataMasked === true,
        error: typeof item.errorCategory === 'string' ? item.errorCategory : null, correlationId: typeof item.requestId === 'string' ? item.requestId : row.id, action: row.action };
    }) };
  }

  async statistics(tenantId: string, exposedTools = 0) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [enabled, events, clients, sessions, executionTotals] = await Promise.all([
      this.isEnabled(tenantId),
      this.prisma.auditLog.count({ where: { tenantId, action: 'mcp.server.tool_executed', createdAt: { gte: since } } }),
      this.prisma.mcpOAuthClient.count({ where: { tenantId, revokedAt: null } }),
      this.prisma.mcpOAuthToken.count({ where: { tenantId, revokedAt: null, expiresAt: { gt: new Date() }, client: { revokedAt: null } } }),
      this.prisma.$queryRaw<Array<{ total: bigint; successful: bigint; failed: bigint; averageMs: number | null }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE details->>'status' = 'SUCCESS')::bigint AS successful,
          COUNT(*) FILTER (WHERE details->>'status' = 'FAILED')::bigint AS failed,
          AVG(NULLIF(details->>'durationMs', '')::numeric) FILTER (WHERE details->>'status' IN ('SUCCESS', 'FAILED'))::float8 AS "averageMs"
        FROM audit_logs WHERE tenant_id = ${tenantId} AND action = 'mcp.server.tool_executed'
      `),
    ]);
    const totals = executionTotals[0] ?? { total: 0n, successful: 0n, failed: 0n, averageMs: null };
    return { enabled, executions24h: events, authorizedClients: clients, activeSessions: sessions, activeConnections: sessions,
      totalRequests: Number(totals.total), successfulExecutions: Number(totals.successful), failedExecutions: Number(totals.failed),
      averageResponseTimeMs: totals.averageMs ?? 0, exposedTools, endpoint: this.publicServerUrl()?.toString() ?? null,
      healthy: Boolean(this.publicServerUrl()), transport: 'STREAMABLE_HTTP', authentication: 'OAuth 2.0 client credentials' };
  }

  async testTool(principal: AuthPrincipal, toolId: string, args: unknown) {
    const catalog = await this.registry.catalog(principal);
    const tool = catalog.find((entry) => entry.id === toolId && entry.readOnly === true);
    const policy = await this.prisma.mcpToolExposure.findUnique({ where: { tenantId_toolId: { tenantId: principal.tenantId, toolId } } });
    if (!tool || !policy?.enabled || !policy.readOnly) throw new NotFoundException('MCP_TOOL_NOT_EXPOSED');
    const result = await this.executeTool(principal, 'admin-test', toolId, args, catalog, await this.settings(principal.tenantId), policy);
    return { success: !result.isError, result: result.structuredContent ?? null, error: result.isError ? result.content?.[0]?.text ?? 'Tool test failed.' : null };
  }

  private async createMcpServer(authInfo?: AuthInfo, incomingRequestId?: string) {
    if (!authInfo) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Missing token principal');
    const { tenantId, userId } = (authInfo.extra ?? {}) as { tenantId?: string; userId?: string };
    if (!tenantId || !userId) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token principal');
    const principal: AuthPrincipal = { tenantId, userId, authMethod: 'jwt' };
    const settings = await this.settings(tenantId);
    const catalog = (await this.registry.catalog(principal)).filter((tool) => !tool.id.startsWith('mcp_') && tool.readOnly === true);
    const client = await this.prisma.mcpOAuthClient.findUnique({ where: { clientId: authInfo.clientId }, select: { allowedTools: true } });
    if (!client) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid client');
    const policies = await this.prisma.mcpToolExposure.findMany({ where: { tenantId, enabled: true, readOnly: true } });
    const policyById = new Map(policies.map((policy) => [policy.toolId, policy]));
    const clientTools = Array.isArray(client.allowedTools) ? new Set(client.allowedTools.filter((tool): tool is string => typeof tool === 'string')) : null;
    const exposed = catalog.filter((tool) => policyById.has(tool.id) && (!clientTools || clientTools.has(tool.id)));
    const server = new McpServer({ name: 'ICN AI', version: '1.0.0' }, { capabilities: { tools: {} } });
    const names = new Set<string>();
    for (const entry of exposed) {
      const name = `icn_${entry.id.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 128);
      if (names.has(name)) continue;
      names.add(name);
      const schema = jsonSchema(stripSecurityAnnotations(entry.input));
      const policy = policyById.get(entry.id)!;
      server.registerTool(name, {
        title: entry.id,
        description: `${entry.description}\n\nExternal exposure: ${policy.sensitivity.toLocaleLowerCase()}, read only. Results may be masked.`,
        inputSchema: schema,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      }, async (args) => this.executeTool(principal, authInfo.clientId, entry.id, args, catalog, settings, policy, incomingRequestId));
    }
    await this.audit(tenantId, userId, 'mcp.server.tools_discovered', { clientId: authInfo.clientId, count: exposed.length, decision: 'ALLOW' });
    return server;
  }

  private async executeTool(principal: AuthPrincipal, clientId: string, toolId: string, args: unknown, catalog: Awaited<ReturnType<typeof this.registry.catalog>>, settings: IncomingSettings, policy: Exposure, incomingRequestId?: string) {
    const requestId = incomingRequestId && /^[A-Za-z0-9._:-]{1,100}$/.test(incomingRequestId) ? incomingRequestId : randomUUID();
    const started = Date.now();
    if (!this.allow(`tool:${principal.tenantId}:${principal.userId}`, settings.rateLimitPerMinute)) {
      await this.executionAudit(principal, clientId, toolId, requestId, started, false, 'RATE_LIMITED', args, [...settings.maskFields, ...policy.maskFields]);
      return { isError: true, content: [{ type: 'text' as const, text: 'MCP request rate limit exceeded.' }] };
    }
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const execution = this.registry.execute({ id: toolId, args }, {
        principal, signal: controller.signal, requestId, maxContextChars: 12_000,
        catalog, backendTools: this.backendTools, restore: (value) => value,
      });
      const timeoutResult = new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => { controller.abort(new Error('MCP_TOOL_TIMEOUT')); reject(new Error('MCP_TOOL_TIMEOUT')); }, TOOL_TIMEOUT_MS);
      });
      const result = await Promise.race([execution, timeoutResult]);
      if (result.status !== 'executed') throw new Error('MCP_TOOL_EXECUTION_REJECTED');
      const maskFields = [...settings.maskFields, ...policy.maskFields];
      const shouldMaskPii = settings.maskPersonalData || policy.sensitivity === 'PERSONAL' || policy.sensitivity === 'CONFIDENTIAL';
      const masked = maskMcpData(result.result, maskFields, shouldMaskPii);
      const json = JSON.stringify(masked);
      if (Buffer.byteLength(json, 'utf8') > settings.maxResponseBytes) throw new Error('MCP_RESPONSE_LIMIT');
      await this.executionAudit(principal, clientId, toolId, requestId, started, true, undefined, args, maskFields, true);
      return { content: [{ type: 'text' as const, text: json }], structuredContent: typeof masked === 'object' && masked !== null ? masked as Record<string, unknown> : { value: masked } };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const category = ['MCP_TOOL_TIMEOUT', 'MCP_RESPONSE_LIMIT', 'MCP_TOOL_EXECUTION_REJECTED'].includes(message) ? message : 'MCP_TOOL_FAILED';
      await this.executionAudit(principal, clientId, toolId, requestId, started, false, category, args, [...settings.maskFields, ...policy.maskFields]);
      return { isError: true, content: [{ type: 'text' as const, text: category === 'MCP_RESPONSE_LIMIT' ? 'Tool result exceeded the configured response size limit.' : 'Tool execution failed.' }] };
    } finally { if (timeout) clearTimeout(timeout); }
  }

  private validSettings(input: Partial<IncomingSettings>) {
    const maxResponseBytes = input.maxResponseBytes;
    const rateLimitPerMinute = input.rateLimitPerMinute;
    if (maxResponseBytes !== undefined && (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 1_000_000)) throw new BadRequestException('INVALID_MCP_RESPONSE_LIMIT');
    if (rateLimitPerMinute !== undefined && (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 1 || rateLimitPerMinute > 600)) throw new BadRequestException('INVALID_MCP_RATE_LIMIT');
    return Object.fromEntries(Object.entries({ enabled: input.enabled, maskPersonalData: input.maskPersonalData, maskFields: input.maskFields, maxResponseBytes, rateLimitPerMinute }).filter(([, value]) => value !== undefined));
  }

  private allow(key: string, max: number) {
    const now = Date.now();
    const current = this.limits.get(key);
    if (!current || now - current.startedAt >= 60_000) { this.limits.set(key, { startedAt: now, count: 1 }); return true; }
    if (current.count >= max) return false;
    current.count++;
    if (this.limits.size > 10_000) for (const [entry, value] of this.limits) if (now - value.startedAt > 60_000) this.limits.delete(entry);
    return true;
  }

  private async executionAudit(principal: AuthPrincipal, clientId: string, toolId: string, requestId: string, started: number, success: boolean, errorCategory?: string, args?: unknown, maskFields: string[] = [], masked = false) {
    const safeArgs = maskMcpData(args, maskFields, true);
    await this.audit(principal.tenantId, principal.userId, 'mcp.server.tool_executed', {
      clientId, toolName: toolId, arguments: safeArgs, durationMs: Date.now() - started,
      authorization: 'ALLOW', status: success ? 'SUCCESS' : 'FAILED', ...(errorCategory ? { errorCategory } : {}),
      dataMasked: masked, requestId,
    });
  }

  private audit(tenantId: string | null, userId: string | null, action: string, details: Record<string, unknown>, ipAddress?: string) {
    return this.prisma.auditLog.create({ data: { tenantId, userId, action, ipAddress: ipAddress?.slice(0, 100), details: details as Prisma.InputJsonValue } });
  }
}
