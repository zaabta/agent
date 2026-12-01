import {
  Inject,
  Injectable,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import {
  AtomicCookieCredentialAdapter,
  OAuth2RefreshCredentialAdapter,
} from './custom-tool-credential-adapters.js';
import { McpClientManager } from './mcp-client-manager.js';
import type { ToolDefinition } from './custom-tool-definition.js';
import { ConnectionProfileManager } from './connection-profile-manager.js';
import { ConnectionCredentialResolver } from './connection-credential-resolver.js';
import { CustomToolManager } from './custom-tool-manager.js';
import { ConnectionCredentialManager } from './connection-credential-manager.js';
import { BackendMcpTools } from './backend-mcp-tools.js';
import { backendCallSchema } from './backend-tool.schemas.js';
import { BackendToolCatalog } from './backend-tool-catalog.js';
import { BackendToolExecutor } from './backend-tool-executor.js';
export { retryTransientCustomGet } from './backend-tool-executor.js';

export { backendCallSchema, backendCallLLMSchema } from './backend-tool.schemas.js';

@Injectable()
export class BackendTools implements OnModuleDestroy {
  private readonly catalogManager: BackendToolCatalog;
  private readonly atomicCredentials = new AtomicCookieCredentialAdapter();
  private readonly oauthCredentials = new OAuth2RefreshCredentialAdapter();
  private readonly mcp = new McpClientManager();
  private readonly profiles: ConnectionProfileManager;
  private readonly credentialResolver: ConnectionCredentialResolver;
  private readonly customTools: CustomToolManager;
  private readonly credentials: ConnectionCredentialManager;
  private readonly mcpTools: BackendMcpTools;
  private readonly executor: BackendToolExecutor;
  constructor(@Optional() @Inject(PrismaService) private readonly prisma?: PrismaService) {
    this.profiles = new ConnectionProfileManager(prisma, (prefix) => this.mcp.invalidatePrefix(prefix));
    this.catalogManager = new BackendToolCatalog(prisma, this.profiles);
    this.credentialResolver = new ConnectionCredentialResolver(prisma, this.profiles, this.atomicCredentials, this.oauthCredentials);
    this.customTools = new CustomToolManager(prisma, this.profiles);
    this.credentials = new ConnectionCredentialManager(prisma, this.profiles, this.credentialResolver, this.atomicCredentials,
      (prefix) => this.mcp.invalidatePrefix(prefix));
    this.mcpTools = new BackendMcpTools(prisma, this.profiles, this.credentialResolver, this.mcp);
    this.executor = new BackendToolExecutor(prisma, this.profiles, this.credentialResolver, this.catalogManager, this.mcpTools);
  }

  async onModuleDestroy() { await this.mcp.close(); }

  async listConnectionCredentials(profileId: string, tenantId: string) {
    return this.credentials.list(profileId, tenantId);
  }

  async connectUserCredential(profileId: string, input: { accessToken: string; refreshToken: string; expiresIn: number }, principal: AuthPrincipal) {
    return this.credentials.connectUser(profileId, input, principal);
  }

  async connectAtomicUserCredential(profileId: string, email: string, password: string, principal: AuthPrincipal) {
    return this.credentials.connectAtomicUser(profileId, email, password, principal);
  }

  async disconnectUserCredential(profileId: string, principal: AuthPrincipal) {
    return this.credentials.disconnectUser(profileId, principal);
  }

  async userCredentialStatus(profileId: string, principal: AuthPrincipal) {
    return this.credentials.status(profileId, principal);
  }

  async loginConnectionCredential(profileId: string, name: string, email: string, password: string, userId: string, tenantId: string) {
    return this.credentials.loginShared(profileId, name, email, password, userId, tenantId);
  }

  register<T extends z.ZodType>(
    tool: Omit<import('./backend-tool-catalog.js').ReadTool, 'inputSchema' | 'execute' | 'validateArgs'> & {
      input: T;
      execute: (args: z.output<T>, principal: AuthPrincipal, signal: AbortSignal) => Promise<string>;
    },
  ) {
    this.catalogManager.register(tool);
  }

  async catalog(principal: AuthPrincipal) {
    return this.catalogManager.catalog(principal);
  }

  async hasEnabledTools(principal: AuthPrincipal) {
    return this.catalogManager.hasEnabledTools(principal);
  }

  async execute(
    call: z.infer<typeof backendCallSchema>,
    principal: AuthPrincipal,
    parentSignal?: AbortSignal,
    onStart?: () => Promise<void>,
    context: {
      logicalRequestId?: string;
      conversationId?: string;
      snapshotVersion?: number;
      isTest?: boolean;
      allowDisabled?: boolean;
      onSchemaValidation?: (outcome: 'valid' | 'invalid') => void;
    } = {},
  ): Promise<unknown> {
    return this.executor.execute(call, principal, parentSignal, onStart, context);
  }

  async listConnectionProfiles(tenantId: string) {
    return this.profiles.list(tenantId);
  }

  async listAvailableUserConnections(tenantId: string) {
    return this.profiles.listAvailableUserConnections(tenantId);
  }

  async getConnectionProfile(id: string, tenantId: string) {
    return this.profiles.get(id, tenantId);
  }

  async requestPrivateDestinationApproval(id: string, tenantId: string, userId: string) {
    return this.profiles.requestPrivateDestinationApproval(id, tenantId, userId);
  }

  async approvePrivateDestination(id: string, tenantId: string, userId: string, action: 'APPROVED' | 'REJECTED' | 'REVOKED') {
    return this.profiles.approvePrivateDestination(id, tenantId, userId, action);
  }

  async createConnectionProfile(input: { id: string; displayName: string; baseUrl: string; allowLocalHttp?: boolean; privateNetworkAccess?: boolean; authStrategy?: string; tokenUrl?: string; clientId?: string; mcpServerUrl?: string; mcpTransport?: string; mcpAuthMode?: string }, tenantId: string) {
    return this.profiles.create(input, tenantId);
  }

  async updateConnectionProfile(id: string, input: { displayName?: string; baseUrl?: string; allowLocalHttp?: boolean; privateNetworkAccess?: boolean; authStrategy?: string; tokenUrl?: string; clientId?: string; enabled?: boolean; mcpServerUrl?: string | null; mcpTransport?: string; mcpAuthMode?: string; mcpAllowedTools?: string[] }, tenantId: string, userId: string) {
    return this.profiles.update(id, input, tenantId, userId);
  }

  async deleteConnectionProfile(id: string, tenantId: string) {
    return this.profiles.delete(id, tenantId);
  }

  async discoverMcpTools(id: string, tenantId: string, principal: AuthPrincipal) {
    return this.mcpTools.discover(id, tenantId, principal);
  }

  async testMcpConnection(id: string, tenantId: string, principal: AuthPrincipal) {
    return this.mcpTools.testConnection(id, tenantId, principal);
  }

  async listMcpExecutions(id: string, tenantId: string) {
    return this.mcpTools.listExecutions(id, tenantId);
  }

  async listCustomTools(tenantId: string) {
    return this.customTools.list(tenantId);
  }

  async getCustomTool(id: string, tenantId: string) {
    return this.customTools.get(id, tenantId);
  }

  async createCustomTool(input: ToolDefinition, userId: string, tenantId: string) {
    return this.customTools.create(input, userId, tenantId);
  }

  async updateCustomTool(id: string, input: ToolDefinition, userId: string, tenantId: string) {
    return this.customTools.update(id, input, userId, tenantId);
  }

  async setCustomToolEnabled(id: string, enabled: boolean, userId: string, tenantId: string) {
    return this.customTools.setEnabled(id, enabled, userId, tenantId);
  }

  async archiveCustomTool(id: string, userId: string) {
    return this.customTools.archive(id, userId);
  }

  async testCustomTool(id: string, sampleInput: unknown, userId: string, tenantId: string) {
    return this.executor.testCustomTool(id, sampleInput, userId, tenantId);
  }

  async customToolExecutions(id: string, limit = 50, offset = 0) {
    return this.customTools.executionHistory(id, limit, offset);
  }

}
