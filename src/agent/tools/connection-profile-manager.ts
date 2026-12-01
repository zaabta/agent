import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service.js';
import {
  CustomToolError,
  customToolEndpoint,
  resolvePrivateDestination,
  validateCustomToolEndpoint,
  type ConnectionProfile,
} from './custom-http-tool.js';
import { CONNECTION_AUTH_STRATEGY, MCP_AUTH_MODE, MCP_TRANSPORT } from './custom-tool.constants.js';

export function connectionEndpointOptions(
  baseUrl: string,
  endpoint: string,
  allowLocalHttp: boolean,
  privateNetworkAccess: boolean,
  privateDestinationAddresses: string[] = [],
  resolvePrivateDestinationApproval?: (url: URL) => Promise<any>,
) {
  const sameOrigin = new URL(baseUrl).origin === new URL(endpoint).origin;
  return {
    allowLocalHttp,
    privateNetworkAccess: privateNetworkAccess && sameOrigin,
    privateDestinationAddresses: sameOrigin ? privateDestinationAddresses : [],
    ...(sameOrigin && resolvePrivateDestinationApproval ? { resolvePrivateDestinationApproval } : {}),
  };
}

export class ConnectionProfileManager {
  constructor(
    private readonly prisma?: PrismaService,
    private readonly invalidateConnections?: (prefix: string) => Promise<void>,
  ) {}

  private db() {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    return this.prisma as any;
  }

  async list(tenantId: string) {
    try {
      const rows = await this.db().customToolConnectionProfile.findMany({
        where: { tenantId }, include: { privateDestinationApprovals: { orderBy: { createdAt: 'desc' }, take: 1 } },
      });
      return rows.map((row: any) => this.publicConnectionProfile(row));
    } catch (error) {
      throw new BadRequestException(error instanceof CustomToolError ? error.category : 'CONNECTION_PROFILES_UNAVAILABLE');
    }
  }

  async listAvailableUserConnections(tenantId: string) {
    const profiles = await this.db().customToolConnectionProfile.findMany({ where: { tenantId, enabled: true }, orderBy: { displayName: 'asc' } });
    const available = [];
    for (const profile of profiles) {
      if (profile.privateNetworkAccess && !await this.privateDestinationApproval(profile.id, tenantId, new URL(profile.baseUrl))) continue;
      const authenticationCapabilities = {
        atomicPerUserLogin: this.atomicPerUserLoginAvailable(profile),
        oauth2Refresh: this.oauthPerUserConnectionAvailable(profile),
      };
      if (Object.values(authenticationCapabilities).some(Boolean)) available.push({ id: profile.id, displayName: profile.displayName, authenticationCapabilities });
    }
    return available;
  }

  async get(id: string, tenantId: string) {
    const row = await this.db().customToolConnectionProfile.findUnique({
      where: { tenantId_id: { tenantId, id } }, include: { privateDestinationApprovals: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!row) throw new NotFoundException('CONNECTION_PROFILE_NOT_FOUND');
    return this.publicConnectionProfile(row);
  }

  async create(input: { id: string; displayName: string; baseUrl: string; allowLocalHttp?: boolean; privateNetworkAccess?: boolean; authStrategy?: string; tokenUrl?: string; clientId?: string; mcpServerUrl?: string; mcpTransport?: string; mcpAuthMode?: string }, tenantId: string) {
    const data = this.connectionProfileInput(input);
    try {
      if (!data.privateNetworkAccess) await validateCustomToolEndpoint(data.baseUrl, undefined,
        connectionEndpointOptions(data.baseUrl, data.baseUrl, data.allowLocalHttp, false));
      if (data.tokenUrl && !(data.privateNetworkAccess && new URL(data.tokenUrl).origin === new URL(data.baseUrl).origin))
        await validateCustomToolEndpoint(data.tokenUrl, undefined, connectionEndpointOptions(data.baseUrl, data.tokenUrl, data.allowLocalHttp, false));
    } catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'INVALID_ENDPOINT'); }
    try {
      const row = await this.db().customToolConnectionProfile.create({ data: { ...data, ...this.mcpProfileInput(input, data), tenantId } });
      return this.publicConnectionProfile(row);
    } catch (error) {
      if ((error as any)?.code === 'P2002') throw new ConflictException('CONNECTION_PROFILE_EXISTS');
      throw error;
    }
  }

  async delete(id: string, tenantId: string) {
    const db = this.db();
    const row = await db.customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!row) throw new NotFoundException('CONNECTION_PROFILE_NOT_FOUND');
    const inUse = await db.customTool.count({ where: { connectionProfile: id, endpointUrl: null, archivedAt: null } });
    const credentials = await db.customToolConnectionCredential.count({ where: { profileId: id } });
    if (inUse || credentials) throw new ConflictException('CONNECTION_PROFILE_IN_USE');
    await db.customToolConnectionProfile.delete({ where: { tenantId_id: { tenantId, id } } });
    await this.invalidateConnections?.(`${tenantId}:${id}:`);
    return { id, deleted: true };
  }

  async update(id: string, input: { displayName?: string; baseUrl?: string; allowLocalHttp?: boolean; privateNetworkAccess?: boolean; authStrategy?: string; tokenUrl?: string; clientId?: string; enabled?: boolean; mcpServerUrl?: string | null; mcpTransport?: string; mcpAuthMode?: string; mcpAllowedTools?: string[] }, tenantId: string, userId: string) {
    const db = this.db();
    const current = await db.customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!current) throw new NotFoundException('CONNECTION_PROFILE_NOT_FOUND');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new BadRequestException('INVALID_ENABLED_VALUE');
    const data = this.connectionProfileInput({
      id, displayName: input.displayName ?? current.displayName, baseUrl: input.baseUrl ?? current.baseUrl,
      allowLocalHttp: input.allowLocalHttp ?? current.allowLocalHttp,
      privateNetworkAccess: input.privateNetworkAccess ?? current.privateNetworkAccess,
      authStrategy: input.authStrategy ?? current.authStrategy,
      tokenUrl: input.tokenUrl ?? current.tokenUrl ?? undefined,
      clientId: input.clientId ?? current.clientId ?? undefined,
    });
    const oldUrl = new URL(current.baseUrl);
    const newUrl = new URL(data.baseUrl);
    const destinationChanged = oldUrl.hostname.toLowerCase() !== newUrl.hostname.toLowerCase() ||
      Number(oldUrl.port || 443) !== Number(newUrl.port || 443) || (!!current.privateNetworkAccess !== data.privateNetworkAccess);
    const approvalInvalidated = !!current.privateNetworkAccess && (destinationChanged || !data.privateNetworkAccess);
    const privateDestinationAddresses = destinationChanged || !data.privateNetworkAccess ? [] : current.privateDestinationAddresses ?? [];
    if (input.enabled !== false || input.baseUrl !== undefined) {
      try {
        if (!data.privateNetworkAccess) {
          await validateCustomToolEndpoint(data.baseUrl, undefined, connectionEndpointOptions(data.baseUrl, data.baseUrl, data.allowLocalHttp, false));
        } else if (!destinationChanged && await this.privateDestinationApproval(id, tenantId, newUrl)) {
          await validateCustomToolEndpoint(data.baseUrl, undefined, this.profileEndpointOptions({
            ...current, baseUrl: data.baseUrl, privateNetworkAccess: true, privateDestinationAddresses,
          }, data.baseUrl, tenantId));
        }
      } catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'INVALID_ENDPOINT'); }
    }
    if (data.tokenUrl && (input.tokenUrl !== undefined || input.authStrategy === CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH)) {
      try {
        if (!(data.privateNetworkAccess && new URL(data.tokenUrl).origin === newUrl.origin))
          await validateCustomToolEndpoint(data.tokenUrl, undefined, connectionEndpointOptions(data.baseUrl, data.tokenUrl, data.allowLocalHttp, false));
      } catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'INVALID_TOKEN_ENDPOINT'); }
    }
    const row = await db.$transaction(async (tx: any) => {
      if (approvalInvalidated) await tx.privateDestinationApproval.updateMany({
        where: { tenantId, profileId: id, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'SUPERSEDED', revokedAt: new Date(), revokedBy: userId },
      });
      const updated = await tx.customToolConnectionProfile.update({
        where: { tenantId_id: { tenantId, id } },
        data: {
          displayName: data.displayName, baseUrl: data.baseUrl, allowLocalHttp: data.allowLocalHttp,
          privateNetworkAccess: data.privateNetworkAccess, privateDestinationAddresses,
          authStrategy: data.authStrategy, tokenUrl: data.tokenUrl, clientId: data.clientId,
          ...this.mcpProfileInput(input, data, current), ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        },
        include: { privateDestinationApprovals: { orderBy: { createdAt: 'desc' }, take: 1 } },
      });
      if (approvalInvalidated) await tx.auditLog.create({ data: {
        tenantId, userId, action: 'PRIVATE_DESTINATION_APPROVAL_SUPERSEDED',
        details: { profileId: id, oldHostname: oldUrl.hostname.toLowerCase(), oldPort: Number(oldUrl.port || 443),
          oldAddresses: current.privateDestinationAddresses ?? [], newHostname: newUrl.hostname.toLowerCase(),
          newPort: Number(newUrl.port || 443), newAddresses: privateDestinationAddresses },
      } });
      return updated;
    });
    await this.invalidateConnections?.(`${tenantId}:${id}:`);
    return this.publicConnectionProfile(row);
  }

  async requestPrivateDestinationApproval(id: string, tenantId: string, userId: string) {
    const db = this.db();
    const current = await db.customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!current) throw new NotFoundException('CONNECTION_PROFILE_NOT_FOUND');
    if (!current.enabled || !current.privateNetworkAccess) throw new BadRequestException('PRIVATE_DESTINATION_OPT_IN_REQUIRED');
    let destination;
    try { destination = await this.resolvePrivateDestination(current.baseUrl); }
    catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'PRIVATE_DESTINATION_INVALID'); }
    const created = await db.$transaction(async (tx: any) => {
      const locked = await tx.customToolConnectionProfile.update({ where: { tenantId_id: { tenantId, id } }, data: { privateDestinationAddresses: destination.addresses } });
      const url = new URL(locked.baseUrl);
      if (!locked.enabled || !locked.privateNetworkAccess || url.hostname.toLowerCase() !== destination.hostname || Number(url.port || 443) !== destination.port)
        throw new ConflictException('PRIVATE_DESTINATION_REAPPROVAL_REQUIRED');
      const latest = await tx.privateDestinationApproval.findFirst({ where: { tenantId, profileId: id, status: { in: ['PENDING', 'APPROVED'] } }, orderBy: { createdAt: 'desc' } });
      if (latest && latest.hostname === destination.hostname && latest.port === destination.port && JSON.stringify(latest.addresses) === JSON.stringify(destination.addresses)) return latest;
      await tx.privateDestinationApproval.updateMany({
        where: { tenantId, profileId: id, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'SUPERSEDED', revokedAt: new Date(), revokedBy: userId },
      });
      const approval = await tx.privateDestinationApproval.create({ data: {
        tenantId, profileId: id, hostname: destination.hostname, port: destination.port,
        addresses: destination.addresses, status: 'PENDING', requestedBy: userId,
      } });
      await tx.auditLog.create({ data: { tenantId, userId, action: 'PRIVATE_DESTINATION_APPROVAL_REQUESTED', details: { profileId: id, hostname: destination.hostname, port: destination.port, addresses: destination.addresses } } });
      return approval;
    });
    return this.publicDestinationApproval(created);
  }

  async approvePrivateDestination(id: string, tenantId: string, userId: string, action: 'APPROVED' | 'REJECTED' | 'REVOKED') {
    const db = this.db();
    const current = await db.customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id } } });
    if (!current) throw new NotFoundException('CONNECTION_PROFILE_NOT_FOUND');
    const pending = await db.privateDestinationApproval.findFirst({ where: { tenantId, profileId: id, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    const target = action === 'REVOKED'
      ? await db.privateDestinationApproval.findFirst({ where: { tenantId, profileId: id, status: 'APPROVED' }, orderBy: { approvedAt: 'desc' } })
      : pending;
    if (!target) throw new ConflictException('PRIVATE_DESTINATION_APPROVAL_NOT_FOUND');
    if (action === 'APPROVED') {
      const currentUrl = new URL(current.baseUrl);
      if (!current.enabled || !current.privateNetworkAccess || currentUrl.hostname.toLowerCase() !== target.hostname ||
        Number(currentUrl.port || 443) !== target.port || JSON.stringify(current.privateDestinationAddresses ?? []) !== JSON.stringify(target.addresses))
        throw new ConflictException('PRIVATE_DESTINATION_REAPPROVAL_REQUIRED');
      let latest;
      try { latest = await this.resolvePrivateDestination(current.baseUrl); }
      catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'PRIVATE_DESTINATION_INVALID'); }
      if (latest.hostname !== target.hostname || latest.port !== target.port || JSON.stringify(latest.addresses) !== JSON.stringify(target.addresses)) {
        await db.$transaction(async (tx: any) => {
          const changed = await tx.privateDestinationApproval.updateMany({ where: { id: target.id, status: 'PENDING' }, data: { status: 'SUPERSEDED', revokedAt: new Date(), revokedBy: userId } });
          if (changed.count !== 1) throw new ConflictException('PRIVATE_DESTINATION_APPROVAL_NOT_FOUND');
          await tx.customToolConnectionProfile.update({ where: { tenantId_id: { tenantId, id } }, data: { privateDestinationAddresses: latest.addresses } });
          const refreshed = await tx.privateDestinationApproval.create({ data: { tenantId, profileId: id, hostname: latest.hostname, port: latest.port, addresses: latest.addresses, status: 'PENDING', requestedBy: target.requestedBy } });
          await tx.auditLog.create({ data: { tenantId, userId, action: 'PRIVATE_DESTINATION_APPROVAL_SUPERSEDED', details: { profileId: id, hostname: latest.hostname, port: latest.port, oldAddresses: target.addresses, newAddresses: latest.addresses, pendingApprovalId: refreshed.id } } });
        });
        throw new ConflictException('PRIVATE_DESTINATION_REAPPROVAL_REQUIRED');
      }
    }
    return db.$transaction(async (tx: any) => {
      const now = new Date();
      const changed = await tx.privateDestinationApproval.updateMany({ where: { id: target.id, status: action === 'REVOKED' ? 'APPROVED' : 'PENDING' },
        data: { status: action, reviewedBy: userId, reviewedAt: now,
          ...(action === 'APPROVED' ? { approvedBy: userId, approvedAt: now } : {}),
          ...(action === 'REVOKED' ? { revokedBy: userId, revokedAt: now } : {}) } });
      if (changed.count !== 1) throw new ConflictException('PRIVATE_DESTINATION_APPROVAL_NOT_FOUND');
      const updated = await tx.privateDestinationApproval.findFirst({ where: { id: target.id } });
      await tx.auditLog.create({ data: { tenantId, userId, action: `PRIVATE_DESTINATION_${action}`, details: { profileId: id, approvalId: target.id, hostname: target.hostname, port: target.port, addresses: target.addresses } } });
      return this.publicDestinationApproval(updated);
    });
  }

  async authProfile(profileId: string, tenantId: string) {
    const profile = await this.resolveConnectionProfile(profileId, tenantId);
    if (!profile || profile.baseUrl.pathname !== '/')
      throw new BadRequestException('AUTH_ENDPOINT_NOT_ALLOWED');
    return profile;
  }

  async privateDestinationApproval(profileId: string, tenantId: string, url: URL) {
    if (url.protocol !== 'https:') return undefined;
    const profile = await this.db().customToolConnectionProfile.findUnique({
      where: { tenantId_id: { tenantId, id: profileId } },
    });
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const port = Number(url.port || 443);
    if (!profile?.enabled || !profile.privateNetworkAccess || new URL(profile.baseUrl).origin !== url.origin ||
      new URL(profile.baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '') !== host ||
      Number(new URL(profile.baseUrl).port || 443) !== port || !profile.privateDestinationAddresses?.length)
      return undefined;
    const row = await this.db().privateDestinationApproval.findFirst({
      where: {
        tenantId, profileId, hostname: host, port, status: 'APPROVED',
        addresses: { equals: profile.privateDestinationAddresses },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { approvedAt: 'desc' },
    });
    return row ? { hostname: row.hostname, port: row.port, addresses: row.addresses } : undefined;
  }

  resolvePrivateDestination(endpoint: string) {
    return resolvePrivateDestination(endpoint);
  }

  profileEndpointOptions(row: any, endpoint: string, tenantId: string) {
    return connectionEndpointOptions(
      row.baseUrl, endpoint, row.allowLocalHttp, row.privateNetworkAccess,
      row.privateDestinationAddresses ?? [],
      (url) => this.privateDestinationApproval(row.id, tenantId, url),
    );
  }

  atomicPerUserLoginAvailable(profile: any) {
    if (!profile?.enabled || profile.authStrategy !== CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH) return false;
    try {
      const target = customToolEndpoint(profile.baseUrl, this.profileEndpointOptions(profile, profile.baseUrl, profile.tenantId));
      return target.profile.baseUrl.pathname === '/';
    } catch {
      return false;
    }
  }

  oauthPerUserConnectionAvailable(profile: any) {
    if (!profile?.enabled || profile.authStrategy !== CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH || !profile.tokenUrl || !profile.clientId)
      return false;
    try {
      customToolEndpoint(profile.baseUrl, this.profileEndpointOptions(profile, profile.baseUrl, profile.tenantId));
      customToolEndpoint(profile.tokenUrl, this.profileEndpointOptions(profile, profile.tokenUrl, profile.tenantId));
      return true;
    } catch {
      return false;
    }
  }

  async connectionProfilesFor(tenantId: string) {
    const profiles: Record<string, ConnectionProfile> = {};
    const rows = await this.db().customToolConnectionProfile.findMany({ where: { tenantId, enabled: true } });
    for (const row of rows) {
      try {
        const target = customToolEndpoint(row.baseUrl, this.profileEndpointOptions(row, row.baseUrl, tenantId));
        if (target.profile.privateNetworkAccess && !await target.profile.resolvePrivateDestinationApproval?.(target.profile.baseUrl)) continue;
        profiles[row.id] = target.profile;
      } catch {
        // Invalid database values fail closed.
      }
    }
    return profiles;
  }

  async resolveConnectionProfile(profileId: string, tenantId: string) {
    const row = await this.db().customToolConnectionProfile.findUnique({
      where: { tenantId_id: { tenantId, id: profileId } },
    });
    if (!row || !row.enabled) return undefined;
    try {
      const profile = customToolEndpoint(row.baseUrl, this.profileEndpointOptions(row, row.baseUrl, tenantId)).profile;
      if (profile.privateNetworkAccess && !await profile.resolvePrivateDestinationApproval?.(profile.baseUrl)) return undefined;
      return profile;
    } catch {
      return undefined;
    }
  }

  connectionProfileInput(input: { id: string; displayName: string; baseUrl: string; allowLocalHttp?: boolean; privateNetworkAccess?: boolean; authStrategy?: string; tokenUrl?: string; clientId?: string }) {
    if (!input || typeof input !== 'object') throw new BadRequestException('INVALID_CONNECTION_PROFILE');
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(input.id)) throw new BadRequestException('INVALID_CONNECTION_PROFILE_ID');
    if (typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.trim().length > 120)
      throw new BadRequestException('INVALID_CONNECTION_PROFILE_NAME');
    if (input.allowLocalHttp !== undefined && typeof input.allowLocalHttp !== 'boolean')
      throw new BadRequestException('INVALID_LOCAL_HTTP_POLICY');
    const allowLocalHttp = input.allowLocalHttp ?? false;
    if (input.privateNetworkAccess !== undefined && typeof input.privateNetworkAccess !== 'boolean')
      throw new BadRequestException('INVALID_PRIVATE_NETWORK_POLICY');
    const privateNetworkAccess = input.privateNetworkAccess ?? false;
    const authStrategy = input.authStrategy ?? CONNECTION_AUTH_STRATEGY.NONE;
    if (!Object.values(CONNECTION_AUTH_STRATEGY).includes(authStrategy as any))
      throw new BadRequestException('INVALID_CONNECTION_PROFILE_AUTH');
    let endpoint: string;
    try { endpoint = customToolEndpoint(input.baseUrl, connectionEndpointOptions(input.baseUrl, input.baseUrl, allowLocalHttp, privateNetworkAccess)).endpoint; }
    catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'INVALID_ENDPOINT'); }
    let tokenUrl: string | null = null;
    let clientId: string | null = null;
    if (authStrategy === CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH) {
      if (typeof input.tokenUrl !== 'string' || !input.tokenUrl || typeof input.clientId !== 'string' || !input.clientId.trim() || input.clientId.length > 512)
        throw new BadRequestException('INVALID_OAUTH_CONFIGURATION');
      try { tokenUrl = customToolEndpoint(input.tokenUrl, connectionEndpointOptions(input.baseUrl, input.tokenUrl, allowLocalHttp, privateNetworkAccess)).endpoint; }
      catch (error) { throw new BadRequestException(error instanceof CustomToolError ? error.category : 'INVALID_TOKEN_ENDPOINT'); }
      clientId = input.clientId.trim();
    }
    return { id: input.id, displayName: input.displayName.trim(), baseUrl: endpoint, allowLocalHttp, privateNetworkAccess, privateDestinationAddresses: [], authStrategy, tokenUrl, clientId };
  }

  publicDestinationApproval(row: any) {
    return {
      id: row.id, hostname: row.hostname, port: row.port, addresses: row.addresses,
      status: row.status, requestedBy: row.requestedBy, requestedAt: row.createdAt,
      approvedBy: row.approvedBy, approvedAt: row.approvedAt,
      reviewedBy: row.reviewedBy, reviewedAt: row.reviewedAt,
      revokedBy: row.revokedBy, revokedAt: row.revokedAt, expiresAt: row.expiresAt,
    };
  }

  publicConnectionProfile(row: any) {
    const latestApproval = row.privateDestinationApprovals?.[0];
    const baseUrl = new URL(row.baseUrl);
    const destinationApproved = !row.privateNetworkAccess || (
      latestApproval?.status === 'APPROVED' && latestApproval.hostname === baseUrl.hostname.toLowerCase() &&
      latestApproval.port === Number(baseUrl.port || 443) &&
      JSON.stringify(latestApproval.addresses) === JSON.stringify(row.privateDestinationAddresses ?? []) &&
      (!latestApproval.expiresAt || new Date(latestApproval.expiresAt) > new Date())
    );
    return {
      id: row.id, displayName: row.displayName, baseUrl: row.baseUrl,
      allowLocalHttp: row.allowLocalHttp === true, privateNetworkAccess: row.privateNetworkAccess === true,
      privateDestinationAddresses: row.privateDestinationAddresses ?? [],
      destinationApproval: latestApproval ? this.publicDestinationApproval(latestApproval) : null,
      tokenUrl: row.tokenUrl, clientId: row.clientId,
      ...(row.mcpServerUrl ? {
        mcpServerUrl: row.mcpServerUrl, mcpTransport: row.mcpTransport, mcpAuthMode: row.mcpAuthMode,
        mcpAllowedTools: row.mcpAllowedTools ?? [], mcpDiscoveredTools: row.mcpDiscoveredTools ?? [],
        mcpConnectionStatus: row.mcpConnectionStatus ?? 'DISCONNECTED', mcpLastDiscoveryAt: row.mcpLastDiscoveryAt,
      } : {}),
      host: baseUrl.hostname, trustedInternal: false, authStrategy: row.authStrategy, enabled: row.enabled,
      authenticationCapabilities: {
        atomicPerUserLogin: destinationApproved && this.atomicPerUserLoginAvailable(row),
        oauth2Refresh: destinationApproved && this.oauthPerUserConnectionAvailable(row),
      },
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  mcpProfileInput(input: any, base: any, current?: any) {
    const url = input.mcpServerUrl === undefined ? current?.mcpServerUrl : input.mcpServerUrl;
    const transport = input.mcpTransport ?? current?.mcpTransport ?? (url ? MCP_TRANSPORT.STREAMABLE_HTTP : null);
    const authMode = input.mcpAuthMode ?? current?.mcpAuthMode ?? (url ? MCP_AUTH_MODE.NONE : null);
    const allowed = input.mcpAllowedTools ?? current?.mcpAllowedTools ?? [];
    if (!url) return current?.mcpServerUrl || input.mcpServerUrl === null
      ? { mcpServerUrl: null, mcpTransport: null, mcpAuthMode: null, mcpAllowedTools: [], mcpDiscoveredTools: [], mcpConnectionStatus: 'DISCONNECTED', mcpLastDiscoveryAt: null }
      : {};
    if (typeof url !== 'string' || transport !== MCP_TRANSPORT.STREAMABLE_HTTP || !Object.values(MCP_AUTH_MODE).includes(authMode as any) ||
      !Array.isArray(allowed) || allowed.length > 200 || !allowed.every((name: unknown) => typeof name === 'string' && name.length <= 128))
      throw new BadRequestException('INVALID_MCP_PROFILE');
    if (authMode === MCP_AUTH_MODE.PER_USER && ![CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH, CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH].includes(base.authStrategy))
      throw new BadRequestException('MCP_PER_USER_AUTH_REQUIRES_PROFILE_AUTH');
    const normalized = customToolEndpoint(url, connectionEndpointOptions(base.baseUrl, url, base.allowLocalHttp, base.privateNetworkAccess, base.privateDestinationAddresses ?? []));
    if (new URL(base.baseUrl).origin !== new URL(url).origin) throw new BadRequestException('MCP_ORIGIN_MISMATCH');
    return { mcpServerUrl: normalized.endpoint, mcpTransport: transport, mcpAuthMode: authMode,
      mcpAllowedTools: [...new Set(allowed)], ...(input.mcpServerUrl !== undefined && input.mcpServerUrl !== current?.mcpServerUrl
        ? { mcpDiscoveredTools: [], mcpConnectionStatus: 'DISCONNECTED', mcpLastDiscoveryAt: null } : {}) };
  }
}
