import { All, BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { buildOAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';
import { ApiAuthGuard } from '../auth/api-auth.guard.js';
import { CurrentPrincipal } from '../auth/current-principal.decorator.js';
import { InstallationOwnerOnly } from '../auth/installation-owner.decorator.js';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { McpServerService } from './mcp-server.service.js';

@Controller()
export class McpServerController {
  constructor(@Inject(McpServerService) private readonly service: McpServerService) {}

  @All('mcp')
  async mcp(@Req() request: Request, @Res() response: Response) {
    await this.service.handle(request, response);
  }

  @Get('.well-known/oauth-protected-resource/mcp')
  async protectedResourceMetadata(@Res() response: Response) {
    const resourceServerUrl = this.service.publicServerUrl();
    if (!resourceServerUrl || !(await this.service.isEnabled())) return response.status(404).end();
    const oauthMetadata = await this.service.oauthMetadata();
    const metadata = buildOAuthProtectedResourceMetadata({ oauthMetadata, resourceServerUrl, scopesSupported: ['mcp'], resourceName: 'ICN AI' });
    return response.json(metadata);
  }

  @Get('.well-known/oauth-authorization-server')
  async authorizationServerMetadata(@Res() response: Response) {
    if (!(await this.service.isEnabled())) return response.status(404).end();
    return response.json(await this.service.oauthMetadata());
  }

  @Post('api/mcp/oauth/token')
  @HttpCode(200)
  async token(@Req() request: Request, @Res() response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
    const result = await this.service.issueToken(request);
    return response.status(result.status).json(result.body);
  }
}

@Controller('api/admin/mcp-server')
@UseGuards(ApiAuthGuard)
@InstallationOwnerOnly()
export class McpServerAdminController {
  constructor(@Inject(McpServerService) private readonly service: McpServerService) {}

  @Get()
  async settings(@CurrentPrincipal() principal: AuthPrincipal) {
    const settings = await this.service.settings(principal.tenantId);
    const tools = await this.service.toolPolicies(principal);
    return { ...settings, endpoint: this.service.publicServerUrl()?.toString() ?? null, stats: await this.service.statistics(principal.tenantId, tools.filter((tool) => tool.enabled && tool.readOnly).length) };
  }

  @Put()
  async updateSettings(@Body() body: Record<string, unknown>, @CurrentPrincipal() principal: AuthPrincipal) {
    const input: Record<string, unknown> = {};
    for (const key of ['enabled', 'maskPersonalData'] as const) if (body[key] !== undefined) {
      if (typeof body[key] !== 'boolean') throw new BadRequestException(`INVALID_${key.toUpperCase()}`);
      input[key] = body[key];
    }
    for (const key of ['maxResponseBytes', 'rateLimitPerMinute'] as const) if (body[key] !== undefined) {
      if (typeof body[key] !== 'number') throw new BadRequestException(`INVALID_${key.toUpperCase()}`);
      input[key] = body[key];
    }
    if (body.maskFields !== undefined) input.maskFields = this.stringList(body.maskFields, 100);
    await this.service.updateSettings(principal.tenantId, principal.userId, input);
    return this.settings(principal);
  }

  @Get('tools')
  tools(@CurrentPrincipal() principal: AuthPrincipal) { return this.service.toolPolicies(principal); }

  @Put('tools/:toolId')
  updateTool(@Param('toolId') toolId: string, @Body() body: Record<string, unknown>, @CurrentPrincipal() principal: AuthPrincipal) {
    if (typeof body.enabled !== 'boolean' || typeof body.readOnly !== 'boolean') throw new BadRequestException('INVALID_MCP_TOOL_POLICY');
    if (typeof body.sensitivity !== 'string') throw new BadRequestException('INVALID_MCP_SENSITIVITY');
    return this.service.updateToolPolicy(principal, toolId, {
      toolId, enabled: body.enabled, readOnly: body.readOnly,
      sensitivity: body.sensitivity, maskFields: this.stringList(body.maskFields ?? [], 100),
    });
  }

  @Post('tools/:toolId/test')
  testTool(@Param('toolId') toolId: string, @Body() body: Record<string, unknown>, @CurrentPrincipal() principal: AuthPrincipal) {
    return this.service.testTool(principal, toolId, body.args ?? {});
  }

  @Get('clients')
  clients(@CurrentPrincipal() principal: AuthPrincipal) { return this.service.clients(principal.tenantId); }

  @Post('clients')
  createClient(@Body() body: Record<string, unknown>, @CurrentPrincipal() principal: AuthPrincipal) {
    if (typeof body.name !== 'string') throw new BadRequestException('INVALID_CLIENT_NAME');
    return this.service.createClient(principal, body.name, body.allowedTools === undefined ? undefined : this.stringList(body.allowedTools, 200));
  }

  @Put('clients/:id')
  updateClient(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentPrincipal() principal: AuthPrincipal) {
    return this.service.updateClientTools(principal, id, this.stringList(body.allowedTools, 200));
  }

  @Get('sessions')
  sessions(@CurrentPrincipal() principal: AuthPrincipal) { return this.service.sessions(principal.tenantId); }

  @Delete('sessions/:id')
  revokeSession(@Param('id') id: string, @CurrentPrincipal() principal: AuthPrincipal) {
    return this.service.revokeSession(principal.tenantId, principal.userId, id);
  }

  @Delete('clients/:id')
  revokeClient(@Param('id') id: string, @CurrentPrincipal() principal: AuthPrincipal) {
    return this.service.revokeClient(principal.tenantId, principal.userId, id);
  }

  @Get('logs')
  logs(@CurrentPrincipal() principal: AuthPrincipal) { return this.service.logs(principal.tenantId); }

  @Get('logs/search')
  searchLogs(@Query() query: Record<string, string | undefined>, @CurrentPrincipal() principal: AuthPrincipal) {
    const page = Number(query.page ?? 1), pageSize = Number(query.pageSize ?? 25);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('INVALID_MCP_LOG_PAGE');
    const date = (value?: string, endOfDay = false) => {
      if (!value) return undefined;
      const parsed = new Date(value);
      if (!Number.isFinite(parsed.getTime())) throw new BadRequestException('INVALID_MCP_LOG_DATE');
      if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value)) parsed.setUTCHours(23, 59, 59, 999);
      return parsed;
    };
    const status = query.status;
    if (status && !['SUCCESS', 'FAILED', 'DENIED'].includes(status)) throw new BadRequestException('INVALID_MCP_LOG_STATUS');
    return this.service.searchLogs(principal.tenantId, { page, pageSize, from: date(query.from), to: date(query.to, true), clientId: query.clientId, toolId: query.toolId, status: status as 'SUCCESS' | 'FAILED' | 'DENIED' | undefined });
  }

  private stringList(value: unknown, maxItems: number) {
    if (!Array.isArray(value) || value.length > maxItems || value.some((item) => typeof item !== 'string' || item.length > 120)) throw new BadRequestException('INVALID_STRING_LIST');
    return [...new Set(value.map((item) => item.trim()).filter(Boolean))];
  }
}
