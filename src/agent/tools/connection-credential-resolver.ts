import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { decryptCredential } from '../../llm-admin/provider-credentials.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { CustomToolError, customToolEndpoint } from './custom-http-tool.js';
import type { CustomToolCredentialAdapter } from './custom-tool-credential-adapters.js';
import type { ConnectionProfileManager } from './connection-profile-manager.js';
import { encryptToolCredential } from './tool-credential-security.js';
import { CONNECTION_AUTH_STRATEGY } from './custom-tool.constants.js';

const REFRESH_CREDENTIAL_FIELDS = {
  [CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH]: { ciphertext: 'refreshCookieCiphertext', iv: 'refreshCookieIv', authTag: 'refreshCookieAuthTag' },
  [CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH]: { ciphertext: 'refreshTokenCiphertext', iv: 'refreshTokenIv', authTag: 'refreshTokenAuthTag' },
} as const;

export class ConnectionCredentialResolver {
  constructor(
    private readonly prisma: PrismaService | undefined,
    private readonly profiles: ConnectionProfileManager,
    private readonly atomicCredentials: CustomToolCredentialAdapter,
    private readonly oauthCredentials: CustomToolCredentialAdapter,
  ) {}

  private db() {
    if (!this.prisma) throw new Error('CUSTOM_TOOL_DATABASE_UNAVAILABLE');
    return this.prisma as any;
  }

  async atomicUserAuthProfile(profileId: string, tenantId: string) {
    const profile = await this.profiles.authProfile(profileId, tenantId);
    const record = await this.db().customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id: profileId } } });
    if (!this.profiles.atomicPerUserLoginAvailable(record)) throw new BadRequestException('ATOMIC_ORIGIN_NOT_APPROVED');
    if (profile.privateNetworkAccess && !await profile.resolvePrivateDestinationApproval?.(profile.baseUrl))
      throw new BadRequestException('PRIVATE_DESTINATION_NOT_APPROVED');
    return profile;
  }

  async refresh(initial: any, force: boolean, tenantId: string) {
    const db = this.db().customToolConnectionCredential;
    const originalVersion = initial.credentialVersion;
    const lockId = randomUUID();
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      const latest = await db.findUnique({ where: { id: initial.id } });
      if (!latest || latest.tenantId !== initial.tenantId || latest.userId !== initial.userId || latest.authStatus !== 'ACTIVE')
        throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
      if (latest.credentialVersion > originalVersion) {
        initial.credentialVersion = latest.credentialVersion;
        return decryptCredential({ ciphertext: latest.accessTokenCiphertext, iv: latest.accessTokenIv, authTag: latest.accessTokenAuthTag });
      }
      if (!force && latest.tokenExpiresAt.getTime() > Date.now() + 30_000)
        return decryptCredential({ ciphertext: latest.accessTokenCiphertext, iv: latest.accessTokenIv, authTag: latest.accessTokenAuthTag });
      const now = new Date();
      const claim = await db.updateMany({
        where: { id: latest.id, credentialVersion: latest.credentialVersion, authStatus: 'ACTIVE',
          OR: [{ refreshLeaseUntil: null }, { refreshLeaseUntil: { lt: now } }] },
        data: { refreshLeaseId: lockId, refreshLeaseUntil: new Date(now.getTime() + 20_000) },
      });
      if (claim.count !== 1) { await new Promise((resolve) => setTimeout(resolve, 100)); continue; }
      try {
        const storage = REFRESH_CREDENTIAL_FIELDS[latest.authStrategy as keyof typeof REFRESH_CREDENTIAL_FIELDS];
        if (!storage) throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
        const atomic = latest.authStrategy === CONNECTION_AUTH_STRATEGY.ATOMIC_COOKIE_REFRESH;
        const encryptedRefresh = {
          ciphertext: latest[storage.ciphertext], iv: latest[storage.iv], authTag: latest[storage.authTag],
        };
        if (!encryptedRefresh.ciphertext || !encryptedRefresh.iv || !encryptedRefresh.authTag)
          throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
        const refreshToken = decryptCredential(encryptedRefresh);
        let adapter: CustomToolCredentialAdapter;
        let profile: any;
        let adapterConfig: { tokenPath?: string; clientId?: string } | undefined;
        if (atomic) {
          adapter = this.atomicCredentials;
          profile = initial.tenantId === '*' ? await this.profiles.authProfile(initial.profileId, tenantId) : await this.atomicUserAuthProfile(initial.profileId, tenantId);
        } else if (latest.authStrategy === CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH) {
          adapter = this.oauthCredentials;
          const record = await this.db().customToolConnectionProfile.findUnique({ where: { tenantId_id: { tenantId, id: initial.profileId } } });
          if (!record?.enabled || record.authStrategy !== CONNECTION_AUTH_STRATEGY.OAUTH2_REFRESH || !record.tokenUrl || !record.clientId)
            throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
          const endpoint = customToolEndpoint(record.tokenUrl, this.profiles.profileEndpointOptions(record, record.tokenUrl, tenantId));
          profile = endpoint.profile;
          adapterConfig = { tokenPath: endpoint.path, clientId: record.clientId };
        } else throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
        const result = await adapter.refresh(profile, refreshToken, adapterConfig);
        const access = encryptToolCredential(result.accessToken);
        const nextRefresh = result.refreshToken ? encryptToolCredential(result.refreshToken) : encryptedRefresh;
        const refreshFields = {
          [storage.ciphertext]: nextRefresh.ciphertext,
          [storage.iv]: nextRefresh.iv,
          [storage.authTag]: nextRefresh.authTag,
        };
        const saved = await db.updateMany({
          where: { id: latest.id, tenantId: latest.tenantId, userId: latest.userId, credentialVersion: latest.credentialVersion, refreshLeaseId: lockId },
          data: { accessTokenCiphertext: access.ciphertext, accessTokenIv: access.iv, accessTokenAuthTag: access.authTag, ...refreshFields,
            tokenExpiresAt: new Date(Date.now() + result.expiresIn * 1000), lastRefreshedAt: new Date(), credentialVersion: { increment: 1 },
            refreshLeaseId: null, refreshLeaseUntil: null, authStatus: 'ACTIVE' },
        });
        if (saved.count === 1) { initial.credentialVersion = latest.credentialVersion + 1; return result.accessToken; }
      } catch {
        await db.updateMany({
          where: { id: latest.id, tenantId: latest.tenantId, userId: latest.userId, credentialVersion: latest.credentialVersion, refreshLeaseId: lockId },
          data: { authStatus: 'EXPIRED', refreshLeaseId: null, refreshLeaseUntil: null },
        });
        throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
      }
    }
    throw new CustomToolError('CONNECTION_AUTHENTICATION_FAILED');
  }
}
