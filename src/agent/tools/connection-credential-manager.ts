import { BadGatewayException, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { CustomToolError } from './custom-http-tool.js';
import type { AtomicCookieCredentialAdapter } from './custom-tool-credential-adapters.js';
import type { ConnectionProfileManager } from './connection-profile-manager.js';
import { ConnectionCredentialResolver } from './connection-credential-resolver.js';
import { encryptToolCredential } from './tool-credential-security.js';
import { CONNECTION_AUTH_STRATEGY } from './custom-tool.constants.js';
import type { PerUserConnectionAuthStrategy } from './custom-tool.types.js';

/** Owns credential CRUD; token refresh mechanics live in ConnectionCredentialResolver. */
export class ConnectionCredentialManager {
  constructor(
    private readonly prisma: PrismaService | undefined,
    private readonly profiles: ConnectionProfileManager,
    private readonly resolver: ConnectionCredentialResolver,
    private readonly atomicCredentials: Pick<AtomicCookieCredentialAdapter, 'login'>,
    private readonly invalidateConnections: (prefix: string) => Promise<void>,
  ) {}

  private db() {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    return this.prisma as any;
  }

  async list(profileId: string, tenantId: string) {
    await this.profiles.authProfile(profileId, tenantId);
    return this.db().customToolConnectionCredential.findMany({
      where: { profileId, tenantId: '*', userId: '*' },
      select: { id: true, name: true, authStrategy: true, tokenExpiresAt: true, lastRefreshedAt: true, credentialVersion: true, authStatus: true },
      orderBy: { name: 'asc' },
    });
  }

  async connectUser(profileId: string, input: { accessToken: string; refreshToken: string; expiresIn: number }, principal: AuthPrincipal) {
    const profile = await this.db().customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId: principal.tenantId, id: profileId } } });
    if (!profile?.enabled || profile.authStrategy !== CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH) throw new BadRequestException('PER_USER_AUTH_UNAVAILABLE');
    const validToken = (value: unknown) => typeof value === 'string' && value.length >= 8 && value.length <= 8192 && !/[\u0000-\u001f\u007f]/.test(value);
    if (!validToken(input?.accessToken) || !validToken(input?.refreshToken) ||
      !Number.isInteger(input?.expiresIn) || input.expiresIn < 1 || input.expiresIn > 86_400)
      throw new BadRequestException('INVALID_CONNECTION_CREDENTIAL');
    await this.storePerUser(profileId, principal, CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH, input.accessToken, input.refreshToken, input.expiresIn);
    await this.invalidateConnections(`${principal.tenantId}:${profileId}:${principal.userId}:`);
    return this.status(profileId, principal);
  }

  async connectAtomicUser(profileId: string, email: string, password: string, principal: AuthPrincipal) {
    const profile = await this.resolver.atomicUserAuthProfile(profileId, principal.tenantId);
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120 ||
      typeof password !== 'string' || password.length < 8 || password.length > 1024)
      throw new BadRequestException('INVALID_ATOMIC_CREDENTIALS');
    try {
      const tokens = await this.atomicCredentials.login(profile, email, password);
      if (!tokens.refreshToken) throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
      await this.storePerUser(profileId, principal, CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH, tokens.accessToken, tokens.refreshToken, tokens.expiresIn);
      await this.invalidateConnections(`${principal.tenantId}:${profileId}:${principal.userId}:`);
      return this.status(profileId, principal);
    } catch (error) {
      if (!(error instanceof CustomToolError)) throw error;
      if (error.statusCode === 401) throw new UnauthorizedException('ATOMIC_CREDENTIALS_INVALID');
      throw new BadGatewayException('ATOMIC_CONNECTION_FAILED');
    }
  }

  private async storePerUser(profileId: string, principal: AuthPrincipal,
    authStrategy: PerUserConnectionAuthStrategy, accessToken: string, refreshToken: string, expiresIn: number) {
    const access = encryptToolCredential(accessToken);
    const refresh = encryptToolCredential(refreshToken);
    const refreshFields = authStrategy === CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH
      ? { refreshCookieCiphertext: refresh.ciphertext, refreshCookieIv: refresh.iv, refreshCookieAuthTag: refresh.authTag,
          refreshTokenCiphertext: null, refreshTokenIv: null, refreshTokenAuthTag: null }
      : { refreshCookieCiphertext: null, refreshCookieIv: null, refreshCookieAuthTag: null,
          refreshTokenCiphertext: refresh.ciphertext, refreshTokenIv: refresh.iv, refreshTokenAuthTag: refresh.authTag };
    const key = { profileId, name: 'per-user', tenantId: principal.tenantId, userId: principal.userId };
    await this.db().customToolConnectionCredential.upsert({
      where: { profileId_name_tenantId_userId: key },
      create: { ...key, authStrategy, accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv,
        accessTokenAuthTag: access.authTag, ...refreshFields, tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
        lastRefreshedAt: new Date(), authStatus: 'ACTIVE', credentialVersion: 1, createdBy: principal.userId },
      update: { authStrategy, accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv,
        accessTokenAuthTag: access.authTag, ...refreshFields, tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
        lastRefreshedAt: new Date(), credentialVersion: { increment: 1 }, refreshLeaseId: null,
        refreshLeaseUntil: null, authStatus: 'ACTIVE' },
    });
  }

  async disconnectUser(profileId: string, principal: AuthPrincipal) {
    await this.db().customToolConnectionCredential.deleteMany({ where: { profileId, name: 'per-user', tenantId: principal.tenantId, userId: principal.userId } });
    await this.invalidateConnections(`${principal.tenantId}:${profileId}:${principal.userId}:`);
    return this.status(profileId, principal);
  }

  async status(profileId: string, principal: AuthPrincipal) {
    const row = await this.db().customToolConnectionCredential.findUnique({
      where: { profileId_name_tenantId_userId: { profileId, name: 'per-user', tenantId: principal.tenantId, userId: principal.userId } },
      select: { authStatus: true, tokenExpiresAt: true, lastRefreshedAt: true },
    });
    return { connected: row?.authStatus === 'ACTIVE', authStatus: row?.authStatus ?? 'DISCONNECTED',
      tokenExpiresAt: row?.tokenExpiresAt ?? null, lastRefreshedAt: row?.lastRefreshedAt ?? null };
  }

  async loginShared(profileId: string, name: string, email: string, password: string, userId: string, tenantId: string) {
    const profile = await this.profiles.authProfile(profileId, tenantId);
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || !email || email.length > 254 || !password || password.length > 1024)
      throw new BadRequestException('INVALID_CONNECTION_CREDENTIAL');
    let result;
    try { result = await this.atomicCredentials.login(profile, email, password); }
    catch (error) { if (error instanceof CustomToolError) throw new BadRequestException(error.category); throw error; }
    const access = encryptToolCredential(result.accessToken);
    const refresh = encryptToolCredential(result.refreshToken!);
    return this.db().customToolConnectionCredential.upsert({
      where: { profileId_name_tenantId_userId: { profileId, name, tenantId: '*', userId: '*' } },
      create: { profileId, name, tenantId: '*', userId: '*', authStrategy: CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH,
        accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv, accessTokenAuthTag: access.authTag,
        refreshCookieCiphertext: refresh.ciphertext, refreshCookieIv: refresh.iv, refreshCookieAuthTag: refresh.authTag,
        tokenExpiresAt: new Date(Date.now() + result.expiresIn * 1000), lastRefreshedAt: new Date(), authStatus: 'ACTIVE', createdBy: userId },
      update: { authStrategy: CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH, accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv,
        accessTokenAuthTag: access.authTag, refreshCookieCiphertext: refresh.ciphertext, refreshCookieIv: refresh.iv,
        refreshCookieAuthTag: refresh.authTag, tenantId: '*', userId: '*',
        tokenExpiresAt: new Date(Date.now() + result.expiresIn * 1000), lastRefreshedAt: new Date(),
        credentialVersion: { increment: 1 }, refreshLeaseId: null, refreshLeaseUntil: null, authStatus: 'ACTIVE' },
      select: { id: true, profileId: true, name: true, authStrategy: true, tokenExpiresAt: true, lastRefreshedAt: true, credentialVersion: true, authStatus: true },
    });
  }
}
