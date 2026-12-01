import type { CONNECTION_AUTH_STRATEGY, CUSTOM_TOOL_EFFECT, CUSTOM_TOOL_RECORD_TYPE, MCP_AUTH_MODE, MCP_TRANSPORT, TOOL_AUTH_SCOPE } from './custom-tool.constants.js';

export type ToolAuthScope = (typeof TOOL_AUTH_SCOPE)[keyof typeof TOOL_AUTH_SCOPE];
export type ConnectionAuthStrategy = (typeof CONNECTION_AUTH_STRATEGY)[keyof typeof CONNECTION_AUTH_STRATEGY];
export type PerUserConnectionAuthStrategy = Exclude<ConnectionAuthStrategy, 'NONE' | 'SHARED'>;
export type McpTransport = (typeof MCP_TRANSPORT)[keyof typeof MCP_TRANSPORT];
export type McpAuthMode = (typeof MCP_AUTH_MODE)[keyof typeof MCP_AUTH_MODE];
export type CustomToolRecordType = (typeof CUSTOM_TOOL_RECORD_TYPE)[keyof typeof CUSTOM_TOOL_RECORD_TYPE];
export type CustomToolEffect = (typeof CUSTOM_TOOL_EFFECT)[keyof typeof CUSTOM_TOOL_EFFECT];
