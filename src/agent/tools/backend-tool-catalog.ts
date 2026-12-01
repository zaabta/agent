import { z } from 'zod';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ConnectionProfile } from './custom-http-tool.js';
import type { ConnectionProfileManager } from './connection-profile-manager.js';
import { customToolAuthScope } from './custom-tool-policy.js';
import { customToolCallId, mcpToolId } from './tool-identifiers.js';
import { backendCallSchema } from './backend-tool.schemas.js';
import { TOOL_AUTH_SCOPE, CUSTOM_TOOL_EFFECT, MCP_AUTH_MODE } from './custom-tool.constants.js';

export type ReadTool = {
  id: string;
  description: string;
  inputSchema: object;
  validateArgs: (args: unknown) => boolean;
  authorize: (principal: AuthPrincipal) => boolean;
  execute: (args: unknown, principal: AuthPrincipal, signal: AbortSignal) => Promise<string>;
};

export class BackendToolCatalog {
  readonly tools = new Map<string, ReadTool>();
  constructor(private readonly prisma: PrismaService | undefined, private readonly profiles: ConnectionProfileManager) {}

  get(id: string) { return this.tools.get(id); }

  register<T extends z.ZodType>(tool: Omit<ReadTool, 'inputSchema' | 'execute' | 'validateArgs'> & {
    input: T;
    execute: (args: z.output<T>, principal: AuthPrincipal, signal: AbortSignal) => Promise<string>;
  }) {
    backendCallSchema.shape.id.parse(tool.id);
    const description = z.string().trim().min(1).max(300).parse(tool.description);
    if (this.tools.has(tool.id) || this.tools.size >= 16) throw new Error('BACKEND_TOOL_REGISTRATION_REJECTED');
    const inputSchema = z.toJSONSchema(tool.input);
    if (JSON.stringify(inputSchema).length > 2000) throw new Error('BACKEND_TOOL_SCHEMA_TOO_LARGE');
    this.tools.set(tool.id, {
      id: tool.id, authorize: tool.authorize, description, inputSchema,
      validateArgs: (args) => tool.input.safeParse(args).success,
      execute: (args, principal, signal) => tool.execute(tool.input.parse(args) as z.output<T>, principal, signal),
    });
  }

  authScope(row: any): 'NONE' | 'SHARED' | 'PER_USER' {
    return customToolAuthScope(row.authScope, Boolean(row.authSecretId || row.connectionCredentialId));
  }

  async catalog(principal: AuthPrincipal) {
    const built = [...this.tools.values()].filter((tool) => tool.authorize(principal))
      .map((tool) => ({ id: tool.id, description: tool.description, input: tool.inputSchema, source: 'HTTP_API' }));
    if (!this.prisma) return built;
    let profiles: Record<string, ConnectionProfile> = {};
    try { profiles = await this.profiles.connectionProfilesFor(principal.tenantId); } catch { /* Direct endpoints do not need a profile. */ }
    const db = this.prisma as any;
    const rows = principal.userId && principal.authMethod === 'jwt'
      ? await db.customTool.findMany({ where: { enabled: true, archivedAt: null }, orderBy: { name: 'asc' } })
      : [];
    const userProfileIds = rows.filter((row: any) => this.authScope(row) === TOOL_AUTH_SCOPE.PER_USER).map((row: any) => row.connectionProfile);
    const userCredentials = userProfileIds.length ? await db.customToolConnectionCredential.findMany({
      where: { tenantId: principal.tenantId, userId: principal.userId, profileId: { in: userProfileIds }, name: 'per-user', authStatus: 'ACTIVE' },
      select: { profileId: true },
    }).catch(() => []) : [];
    const connectedProfiles = new Set(userCredentials.map((credential: any) => credential.profileId));
    const custom = rows.filter((row: any) =>
      (row.endpointUrl || profiles[row.connectionProfile]) &&
      (!row.connectionCredentialId || row.allowedUserIds?.includes(principal.userId)) &&
      (this.authScope(row) !== TOOL_AUTH_SCOPE.PER_USER || connectedProfiles.has(row.connectionProfile)),
    ).map((row: any) => ({
      id: customToolCallId(row.id), name: row.name, displayName: row.displayName, description: row.description,
      input: row.inputSchema, readOnly: row.effectClassification === CUSTOM_TOOL_EFFECT.READ_ONLY, source: 'HTTP_API',
      ...(row.outputSchema ? { output: row.outputSchema } : {}), version: row.configurationVersion,
    }));
    const mcpRows = principal.userId && principal.authMethod === 'jwt'
      ? await (db.customToolConnectionProfile?.findMany?.({
          where: { tenantId: principal.tenantId, enabled: true, mcpServerUrl: { not: null } },
          select: { id: true, mcpAllowedTools: true, mcpDiscoveredTools: true, mcpAuthMode: true },
        }) ?? Promise.resolve([])).catch(() => [])
      : [];
    const perUserProfiles = mcpRows.filter((row: any) => row.mcpAuthMode === MCP_AUTH_MODE.PER_USER).map((row: any) => row.id);
    const mcpConnected = new Set(perUserProfiles.length ? (await db.customToolConnectionCredential.findMany({
      where: { tenantId: principal.tenantId, userId: principal.userId, profileId: { in: perUserProfiles }, name: 'per-user', authStatus: 'ACTIVE' },
      select: { profileId: true },
    }).catch(() => [])).map((row: any) => row.profileId) : []);
    const existingNames = new Set(custom.flatMap((tool: any) => [tool.name, tool.displayName]
      .filter(Boolean).map((name: string) => name.toLowerCase())));
    const mcp = mcpRows.filter((profile: any) => profile.mcpAuthMode !== MCP_AUTH_MODE.PER_USER || mcpConnected.has(profile.id))
      .flatMap((profile: any) => (Array.isArray(profile.mcpDiscoveredTools) ? profile.mcpDiscoveredTools : [])
        .filter((tool: any) => profile.mcpAllowedTools.includes(tool.name) && !existingNames.has(String(tool.name).toLowerCase()))
        .map((tool: any) => ({ id: mcpToolId(profile.id, tool.name),
          description: `MCP server ${profile.id}: ${String(tool.description ?? tool.name).slice(0, 500)}`,
          input: tool.inputSchema, readOnly: false, source: 'MCP_CLIENT' })));
    return [...built, ...custom, ...mcp];
  }

  async hasEnabledTools(principal: AuthPrincipal) {
    if (!this.prisma || !principal.userId || principal.authMethod !== 'jwt') return false;
    try {
      let profiles: Record<string, ConnectionProfile> = {};
      try { profiles = await this.profiles.connectionProfilesFor(principal.tenantId); } catch { /* Direct endpoints do not need a profile. */ }
      const db = this.prisma as any;
      const rows = await db.customTool.findMany({ where: { enabled: true, archivedAt: null },
        select: { endpointUrl: true, connectionProfile: true, connectionCredentialId: true, allowedUserIds: true, authScope: true, authSecretId: true } });
      const profileIds = rows.filter((row: any) => this.authScope(row) === TOOL_AUTH_SCOPE.PER_USER).map((row: any) => row.connectionProfile);
      const credentials = profileIds.length ? await db.customToolConnectionCredential.findMany({
        where: { tenantId: principal.tenantId, userId: principal.userId, profileId: { in: profileIds }, name: 'per-user', authStatus: 'ACTIVE' },
        select: { profileId: true },
      }) : [];
      const connected = new Set(credentials.map((credential: any) => credential.profileId));
      return rows.some((row: any) => Boolean((row.endpointUrl || profiles[row.connectionProfile]) &&
        (!row.connectionCredentialId || row.allowedUserIds?.includes(principal.userId)) &&
        (this.authScope(row) !== TOOL_AUTH_SCOPE.PER_USER || connected.has(row.connectionProfile))));
    } catch { return false; }
  }
}
