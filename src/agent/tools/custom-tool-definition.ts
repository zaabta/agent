import { BadRequestException } from '@nestjs/common';
import { validateCustomToolEndpoint, CustomToolError, jsonSchema, stripSecurityAnnotations, safeToolPath } from './custom-http-tool.js';
import { customToolAuthScope } from './custom-tool-policy.js';
import type { ToolAuthScope } from './custom-tool.types.js';
import { TOOL_AUTH_SCOPE } from './custom-tool.constants.js';

export const CUSTOM_TOOL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ToolParameter = {
  name: string;
  type: 'string' | 'number' | 'integer' | 'boolean';
  required?: boolean;
  description?: string;
  queryParameter?: string;
};
export type ToolDefinition = {
  name: string;
  displayName?: string;
  description: string;
  endpoint?: string;
  connectionProfile?: string;
  path?: string;
  parameters?: ToolParameter[];
  queryMappings?: Record<string, string>;
  inputSchema?: unknown;
  outputSchema?: unknown;
  timeoutMs?: number;
  maxResponseBytes?: number;
  auth?: { headerName: 'Authorization' | 'X-API-Key'; prefix?: string; secret?: string } | null;
  authScope?: ToolAuthScope;
  connectionCredentialId?: string | null;
  allowedUserIds?: string[];
};

const DEFAULT_OUTPUT_SCHEMA = { type: 'object', properties: {}, required: [], additionalProperties: true };

export async function validateCustomToolDefinition(
  input: ToolDefinition,
  tenantId: string,
  deps: {
    resolveConnectionProfile: (id: string, tenantId: string) => Promise<any>;
    db: () => any;
    privateDestinationApproval: (profileId: string, tenantId: string, url: URL) => Promise<unknown>;
    atomicPerUserLoginAvailable: (profile: any) => boolean;
    oauthPerUserConnectionAvailable: (profile: any) => boolean;
  },
): Promise<ToolDefinition> {

    const fail = (code: string): never => {
      throw new BadRequestException(code);
    };
    if (!input || typeof input !== 'object') return fail('INVALID_TOOL_DEFINITION');
    const authScope = customToolAuthScope(input.authScope, Boolean(input.auth || input.connectionCredentialId));
    if (!Object.values(TOOL_AUTH_SCOPE).includes(authScope)) return fail('INVALID_AUTH_SCOPE');
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(input.name)) return fail('INVALID_TOOL_NAME');
    const displayName =
      typeof input.displayName === 'string' && input.displayName.trim()
        ? input.displayName.trim()
        : input.name;
    if (displayName.length > 100) return fail('INVALID_DISPLAY_NAME');
    if (
      typeof input.description !== 'string' ||
      input.description.trim().length < 3 ||
      input.description.length > 500
    )
      return fail('INVALID_TOOL_DESCRIPTION');
    let endpoint: string | undefined;
    let connectionProfile: string | undefined;
    let path: string;
    if (input.endpoint !== undefined) {
      if (input.connectionProfile !== undefined || input.path !== undefined)
        return fail('INVALID_ENDPOINT_CONFIGURATION');
      try {
        const target = await validateCustomToolEndpoint(input.endpoint);
        endpoint = target.endpoint;
        path = target.path;
      } catch (error) {
        return fail(error instanceof CustomToolError ? error.category : 'INVALID_ENDPOINT');
      }
    } else {
      connectionProfile = input.connectionProfile;
      if (!connectionProfile || typeof input.path !== 'string') return fail('INVALID_ENDPOINT');
      const profile = await deps.resolveConnectionProfile(connectionProfile, tenantId);
      if (!profile) return fail('CONNECTION_PROFILE_UNAVAILABLE');
      try {
        safeToolPath(profile.baseUrl, input.path);
      } catch {
        return fail('INVALID_PATH');
      }
      path = input.path;
    }
    let queryMappings: Record<string, string>;
    let inputSchema: unknown;
    if (input.parameters !== undefined) {
      if (input.inputSchema !== undefined || input.queryMappings !== undefined)
        return fail('INVALID_PARAMETER_CONFIGURATION');
      const parameters = input.parameters;
      if (!Array.isArray(parameters) || parameters.length > 20) return fail('INVALID_PARAMETERS');
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      queryMappings = {};
      for (const parameter of parameters) {
        if (
          !parameter ||
          typeof parameter.name !== 'string' ||
          !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(parameter.name) ||
          Object.hasOwn(properties, parameter.name) ||
          !['string', 'number', 'integer', 'boolean'].includes(parameter.type) ||
          (parameter.description !== undefined &&
            (typeof parameter.description !== 'string' || parameter.description.length > 300)) ||
          (parameter.required !== undefined && typeof parameter.required !== 'boolean')
        )
          return fail('INVALID_PARAMETER');
        const queryParameter = parameter.queryParameter ?? parameter.name;
        if (
          typeof queryParameter !== 'string' ||
          !/^[A-Za-z0-9_.~-]{1,80}$/.test(queryParameter) ||
          Object.hasOwn(queryMappings, queryParameter)
        )
          return fail('INVALID_QUERY_PARAMETER');
        properties[parameter.name] = {
          type: parameter.type,
          ...(parameter.description ? { description: parameter.description } : {}),
        };
        if (parameter.required) required.push(parameter.name);
        queryMappings[queryParameter] = parameter.name;
      }
      inputSchema = { type: 'object', properties, required, additionalProperties: false };
    } else {
      inputSchema = input.inputSchema;
      queryMappings = input.queryMappings ?? {};
    }
    const outputSchema = input.outputSchema ?? DEFAULT_OUTPUT_SCHEMA;
    try {
      jsonSchema(stripSecurityAnnotations(inputSchema));
      jsonSchema(stripSecurityAnnotations(outputSchema), true);
    } catch {
      return fail('INVALID_SCHEMA');
    }
    const properties = (inputSchema as any).properties as Record<string, unknown>;
    if (
      !queryMappings ||
      typeof queryMappings !== 'object' ||
      Array.isArray(queryMappings) ||
      Object.keys(queryMappings).length > 20 ||
      Object.entries(queryMappings).some(
        ([param, key]) =>
          !/^[A-Za-z0-9_.~-]{1,80}$/.test(param) ||
          typeof key !== 'string' ||
          !Object.hasOwn(properties, key),
      )
    )
      return fail('INVALID_QUERY_MAPPINGS');
    if (input.auth !== undefined && input.auth !== null) {
      if (
        !['Authorization', 'X-API-Key'].includes(input.auth.headerName) ||
        (input.auth.secret !== undefined &&
          (typeof input.auth.secret !== 'string' ||
            input.auth.secret.length < 8 ||
            input.auth.secret.length > 2000)) ||
        /[\u0000-\u001f\u007f]/.test(input.auth.secret ?? '') ||
        (input.auth.prefix ?? '').length > 30 ||
        /[\r\n]/.test(input.auth.prefix ?? '')
      )
        return fail('INVALID_AUTH_CONFIGURATION');
    }
    if (input.connectionCredentialId !== undefined && input.connectionCredentialId !== null &&
      !CUSTOM_TOOL_UUID_PATTERN.test(input.connectionCredentialId)) return fail('INVALID_CONNECTION_CREDENTIAL');
    if (input.allowedUserIds !== undefined &&
      (!Array.isArray(input.allowedUserIds) || input.allowedUserIds.length > 100 ||
        input.allowedUserIds.some((id) => typeof id !== 'string' || !CUSTOM_TOOL_UUID_PATTERN.test(id)) ||
        new Set(input.allowedUserIds).size !== input.allowedUserIds.length))
      return fail('INVALID_TOOL_ACCESS_POLICY');
    if (input.connectionCredentialId && input.auth && input.auth !== null)
      return fail('STATIC_AND_SHARED_AUTH_CONFLICT');
    if ((authScope === TOOL_AUTH_SCOPE.NONE && (input.auth || input.connectionCredentialId)) ||
      (authScope === TOOL_AUTH_SCOPE.PER_USER && (input.auth || input.connectionCredentialId || endpoint)))
      return fail('AUTH_SCOPE_CONFIGURATION_MISMATCH');
    if (authScope === TOOL_AUTH_SCOPE.PER_USER) {
      const profile = await deps.db().customToolConnectionProfile.findUnique({
        where: { tenantId_id: { tenantId, id: connectionProfile! } },
      });
      const destinationApproved = !!profile && (!profile.privateNetworkAccess ||
        !!await deps.privateDestinationApproval(profile.id, tenantId, new URL(profile.baseUrl)));
      if (!destinationApproved || (!deps.atomicPerUserLoginAvailable(profile) && !deps.oauthPerUserConnectionAvailable(profile)))
        return fail('PER_USER_AUTH_UNAVAILABLE');
    }
    if (
      input.timeoutMs !== undefined &&
      (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 500 || input.timeoutMs > 30000)
    )
      return fail('INVALID_TIMEOUT');
    if (
      input.maxResponseBytes !== undefined &&
      (!Number.isInteger(input.maxResponseBytes) ||
        input.maxResponseBytes < 256 ||
        input.maxResponseBytes > 1_000_000)
    )
      return fail('INVALID_RESPONSE_LIMIT');
    return {
      ...input,
      endpoint,
      connectionProfile,
      path,
      queryMappings,
      inputSchema,
      outputSchema,
      displayName,
      description: input.description.trim(),
      auth: input.auth,
      authScope,
      connectionCredentialId: input.connectionCredentialId,
      allowedUserIds: input.allowedUserIds,
    };

}
