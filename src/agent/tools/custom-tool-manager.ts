import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { CUSTOM_TOOL_UUID_PATTERN, validateCustomToolDefinition, type ToolDefinition } from './custom-tool-definition.js';
import { customToolAuthScope } from './custom-tool-policy.js';
import { ConnectionProfileManager } from './connection-profile-manager.js';
import { CustomToolError, safeToolPath, validateCustomToolEndpoint } from './custom-http-tool.js';
import { encryptToolCredential } from './tool-credential-security.js';
import { CUSTOM_TOOL_EFFECT, CUSTOM_TOOL_RECORD_TYPE, TOOL_AUTH_SCOPE } from './custom-tool.constants.js';
import type { ToolAuthScope } from './custom-tool.types.js';

/** Persistence and administration for registered HTTP tools. */
export class CustomToolManager {
  constructor(private readonly prisma: PrismaService | undefined, private readonly profiles: ConnectionProfileManager) {}

  private db() {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    return this.prisma as any;
  }

  private scope(row: any): ToolAuthScope {
    return customToolAuthScope(row.authScope, Boolean(row.authSecretId || row.connectionCredentialId));
  }

  private validate(input: ToolDefinition, tenantId: string): Promise<ToolDefinition> {
    return validateCustomToolDefinition(input, tenantId, {
      resolveConnectionProfile: (id, currentTenant) => this.profiles.resolveConnectionProfile(id, currentTenant),
      db: () => this.db(),
      privateDestinationApproval: (id, currentTenant, url) => this.profiles.privateDestinationApproval(id, currentTenant, url),
      atomicPerUserLoginAvailable: (profile) => this.profiles.atomicPerUserLoginAvailable(profile),
      oauthPerUserConnectionAvailable: (profile) => this.profiles.oauthPerUserConnectionAvailable(profile),
    });
  }

  private async validateCredential(definition: ToolDefinition) {
    if (!definition.connectionCredentialId) return;
    const credential = await this.db().customToolConnectionCredential.findUnique({
      where: { id: definition.connectionCredentialId },
      select: { id: true, profileId: true, tenantId: true, userId: true, authStatus: true },
    });
    if (!credential || credential.authStatus !== 'ACTIVE' || credential.tenantId !== '*' || credential.userId !== '*')
      throw new BadRequestException('CONNECTION_CREDENTIAL_UNAVAILABLE');
    if (definition.endpoint || definition.connectionProfile !== credential.profileId)
      throw new BadRequestException('CONNECTION_CREDENTIAL_PROFILE_MISMATCH');
    if (!definition.allowedUserIds?.length) throw new BadRequestException('TOOL_ACCESS_POLICY_REQUIRED');
  }

  private async find(id: string) {
    if (!CUSTOM_TOOL_UUID_PATTERN.test(id)) throw new NotFoundException('CUSTOM_TOOL_NOT_FOUND');
    const row = await this.db().customTool.findFirst({ where: { id, archivedAt: null } });
    if (!row) throw new NotFoundException('CUSTOM_TOOL_NOT_FOUND');
    return row;
  }

  private async present(row: any, tenantId?: string) {
    let endpoint = row.endpointUrl ?? null;
    if (!endpoint) {
      try {
        const profile = tenantId ? await this.profiles.resolveConnectionProfile(row.connectionProfile, tenantId) : undefined;
        if (profile) endpoint = safeToolPath(profile.baseUrl, row.path).href;
      } catch { /* A removed legacy profile has no resolvable endpoint. */ }
    }
    const properties = row.inputSchema?.properties;
    const parameters = properties && typeof properties === 'object' && !Array.isArray(properties)
      ? Object.entries(properties).flatMap(([name, schema]: [string, any]) => {
          if (!['string', 'number', 'integer', 'boolean'].includes(schema?.type)) return [];
          return [{ name, type: schema.type, required: row.inputSchema.required?.includes(name) ?? false,
            ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
            queryParameter: Object.entries(row.queryMappings ?? {}).find(([, key]) => key === name)?.[0] ?? name }];
        })
      : [];
    return {
      id: row.id, name: row.name, displayName: row.displayName, description: row.description,
      type: row.type, endpoint, parameters, connectionProfile: row.connectionProfile, path: row.path,
      queryMappings: row.queryMappings, inputSchema: row.inputSchema, outputSchema: row.outputSchema,
      authHeaderName: row.authHeaderName ?? null, authPrefix: row.authPrefix ?? null, authScope: this.scope(row),
      connectionCredentialId: row.connectionCredentialId ?? null, allowedUserIds: row.allowedUserIds ?? [],
      authSecretRef: row.authSecretId ?? null, authSecretConfigured: Boolean(row.authSecretId), enabled: row.enabled,
      effectClassification: row.effectClassification, timeoutMs: row.timeoutMs, maxResponseBytes: row.maxResponseBytes,
      configurationVersion: row.configurationVersion, createdAt: row.createdAt, updatedAt: row.updatedAt,
      createdBy: row.createdBy, updatedBy: row.updatedBy,
    };
  }

  private async audit(action: string, userId: string, toolId: string, version: number) {
    await this.db().auditLog.create({ data: { userId, action, details: { toolId, version } } });
  }

  async list(tenantId: string) {
    const rows = await this.db().customTool.findMany({ where: { archivedAt: null }, orderBy: { createdAt: 'desc' } });
    return Promise.all(rows.map((row: any) => this.present(row, tenantId)));
  }

  async get(id: string, tenantId: string) { return this.present(await this.find(id), tenantId); }

  async create(input: ToolDefinition, userId: string, tenantId: string) {
    const definition = await this.validate(input, tenantId);
    await this.validateCredential(definition);
    if (definition.auth && !definition.auth.secret) throw new BadRequestException('AUTH_SECRET_REQUIRED');
    const db = this.db();
    const secretId = definition.auth?.secret ? randomUUID() : undefined;
    const encrypted = definition.auth?.secret ? encryptToolCredential(definition.auth.secret) : undefined;
    try {
      const row = await db.$transaction(async (tx: any) => {
        if (encrypted) await tx.customToolSecret.create({ data: { id: secretId, ...encrypted, createdBy: userId } });
        const created = await tx.customTool.create({ data: {
          name: definition.name, displayName: definition.displayName ?? definition.name, description: definition.description,
          type: CUSTOM_TOOL_RECORD_TYPE.HTTP_GET, endpointUrl: definition.endpoint ?? null, connectionProfile: definition.connectionProfile ?? 'direct',
          path: definition.path!, queryMappings: definition.queryMappings!, inputSchema: definition.inputSchema!,
          outputSchema: definition.outputSchema!, authHeaderName: definition.auth?.headerName ?? null,
          authPrefix: definition.auth?.prefix ?? null, authScope: definition.authScope, authSecretId: secretId ?? null,
          connectionCredentialId: definition.connectionCredentialId ?? null, allowedUserIds: definition.allowedUserIds ?? [],
          timeoutMs: definition.timeoutMs ?? 10000, maxResponseBytes: definition.maxResponseBytes ?? 65536,
          enabled: false, effectClassification: CUSTOM_TOOL_EFFECT.READ_ONLY, createdBy: userId, updatedBy: userId,
        } });
        await tx.auditLog.create({ data: { userId, action: 'CUSTOM_TOOL_CREATED', details: { toolId: created.id, version: created.configurationVersion } } });
        return created;
      });
      return this.present(row, tenantId);
    } catch (error) {
      if ((error as any)?.code === 'P2002') throw new ConflictException('TOOL_NAME_EXISTS');
      throw error;
    }
  }

  async update(id: string, input: ToolDefinition, userId: string, tenantId: string) {
    const current = await this.find(id);
    const definition = await this.validate({ ...input, authScope: input.authScope ?? this.scope(current) }, tenantId);
    let connectionCredentialId: string | null = null;
    if (definition.authScope === TOOL_AUTH_SCOPE.SHARED) {
      if (definition.connectionCredentialId !== undefined) connectionCredentialId = definition.connectionCredentialId;
      else if (definition.auth === undefined) connectionCredentialId = current.connectionCredentialId;
    }
    await this.validateCredential({ ...definition, connectionCredentialId, allowedUserIds: definition.allowedUserIds ?? current.allowedUserIds ?? [] });
    if (definition.auth && connectionCredentialId) throw new BadRequestException('STATIC_AND_SHARED_AUTH_CONFLICT');
    if (definition.auth && !definition.auth.secret && !current.authSecretId) throw new BadRequestException('AUTH_SECRET_REQUIRED');
    let secretId: string | undefined;
    let sharedAuthHeaderName: string | null = null;
    let sharedAuthPrefix: string | null = null;
    if (definition.authScope === TOOL_AUTH_SCOPE.SHARED && !connectionCredentialId) {
      if (definition.auth?.secret) secretId = randomUUID();
      else if (definition.auth !== null) secretId = current.authSecretId;
      sharedAuthHeaderName = definition.auth === undefined ? current.authHeaderName : definition.auth?.headerName ?? null;
      sharedAuthPrefix = definition.auth === undefined ? current.authPrefix : definition.auth?.prefix ?? null;
    }
    const encrypted = definition.auth?.secret ? encryptToolCredential(definition.auth.secret) : undefined;
    let row: any;
    try {
      row = await this.db().$transaction(async (tx: any) => {
        if (encrypted) await tx.customToolSecret.create({ data: { id: secretId, ...encrypted, createdBy: userId } });
        const updated = await tx.customTool.update({ where: { id }, data: {
          name: definition.name, displayName: definition.displayName ?? definition.name, description: definition.description,
          type: CUSTOM_TOOL_RECORD_TYPE.HTTP_GET, endpointUrl: definition.endpoint ?? null, connectionProfile: definition.connectionProfile ?? 'direct',
          path: definition.path!, queryMappings: definition.queryMappings!, inputSchema: definition.inputSchema!,
          outputSchema: definition.outputSchema!, authHeaderName: sharedAuthHeaderName,
          authPrefix: sharedAuthPrefix, authScope: definition.authScope, authSecretId: sharedAuthHeaderName ? secretId ?? null : null,
          connectionCredentialId, allowedUserIds: definition.allowedUserIds ?? current.allowedUserIds ?? [],
          timeoutMs: definition.timeoutMs ?? 10000, maxResponseBytes: definition.maxResponseBytes ?? 65536,
          configurationVersion: { increment: 1 }, updatedBy: userId,
        } });
        if (current.authSecretId && current.authSecretId !== updated.authSecretId) await tx.customToolSecret.delete({ where: { id: current.authSecretId } });
        await tx.auditLog.create({ data: { userId, action: 'CUSTOM_TOOL_UPDATED', details: { toolId: id, version: updated.configurationVersion } } });
        return updated;
      });
    } catch (error) {
      if ((error as any)?.code === 'P2002') throw new ConflictException('TOOL_NAME_EXISTS');
      throw error;
    }
    return this.present(row, tenantId);
  }

  async setEnabled(id: string, enabled: boolean, userId: string, tenantId: string) {
    const current = await this.find(id);
    if (typeof enabled !== 'boolean') throw new BadRequestException('INVALID_ENABLED_VALUE');
    if (enabled) {
      try {
        if (current.endpointUrl) await validateCustomToolEndpoint(current.endpointUrl);
        else {
          const profile = await this.profiles.resolveConnectionProfile(current.connectionProfile, tenantId);
          if (!profile) throw new BadRequestException('CONNECTION_PROFILE_UNAVAILABLE');
          if (!profile.trustedInternal) await validateCustomToolEndpoint(profile.baseUrl.href, undefined, {
            allowLocalHttp: profile.loopbackOnly, privateNetworkAccess: profile.privateNetworkAccess,
            privateDestinationAddresses: profile.privateDestinationAddresses,
            resolvePrivateDestinationApproval: profile.resolvePrivateDestinationApproval,
          });
        }
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        throw new BadRequestException(error instanceof CustomToolError ? error.category : 'CONNECTION_PROFILE_INVALID');
      }
    }
    const row = await this.db().customTool.update({ where: { id }, data: { enabled, configurationVersion: { increment: 1 }, updatedBy: userId } });
    await this.audit('CUSTOM_TOOL_TOGGLED', userId, id, row.configurationVersion);
    return this.present(row, tenantId);
  }

  async archive(id: string, userId: string) {
    const current = await this.find(id);
    const row = await this.db().$transaction(async (tx: any) => {
      const archived = await tx.customTool.update({ where: { id }, data: {
        enabled: false, archivedAt: new Date(), authSecretId: null,
        configurationVersion: { increment: 1 }, updatedBy: userId,
      } });
      if (current.authSecretId) await tx.customToolSecret.delete({ where: { id: current.authSecretId } });
      await tx.auditLog.create({ data: { userId, action: 'CUSTOM_TOOL_ARCHIVED', details: { toolId: id, version: archived.configurationVersion } } });
      return archived;
    });
    return { id: row.id, archived: true };
  }

  async executionHistory(id: string, limit = 50, offset = 0) {
    await this.find(id);
    return this.db().customToolExecution.findMany({
      where: { toolId: id }, orderBy: { createdAt: 'desc' },
      take: Math.min(100, Math.max(1, Math.floor(limit))), skip: Math.max(0, Math.floor(offset)),
    });
  }
}
