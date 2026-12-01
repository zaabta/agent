import { createHash } from 'node:crypto';

export const CUSTOM_TOOL_CALL_PREFIX = 'custom_';
export const MCP_TOOL_CALL_PREFIX = 'mcp_';
const MCP_TOOL_CALL_PATTERN = /^mcp_[0-9a-f]{32}$/i;

export const customToolCallId = (id: string) => `${CUSTOM_TOOL_CALL_PREFIX}${id.replaceAll('-', '')}`;
export const mcpToolId = (profileId: string, toolName: string) =>
  `${MCP_TOOL_CALL_PREFIX}${createHash('sha256').update(`${profileId}:${toolName}`).digest('hex').slice(0, 32)}`;

export const isMcpToolCallId = (id: string) => MCP_TOOL_CALL_PATTERN.test(id);

export function customToolIdFromCall(id: string): string | undefined {
  if (!id.startsWith(CUSTOM_TOOL_CALL_PREFIX) || !/^[0-9a-f]{32}$/i.test(id.slice(CUSTOM_TOOL_CALL_PREFIX.length))) return undefined;
  return id.slice(CUSTOM_TOOL_CALL_PREFIX.length).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
