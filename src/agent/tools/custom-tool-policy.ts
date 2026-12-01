import { TOOL_AUTH_SCOPE } from './custom-tool.constants.js';
import type { ToolAuthScope } from './custom-tool.types.js';

export function customToolAuthScope(authScope: unknown, hasSharedCredential: boolean): ToolAuthScope {
  if (Object.values(TOOL_AUTH_SCOPE).includes(authScope as ToolAuthScope)) return authScope as ToolAuthScope;
  return hasSharedCredential ? TOOL_AUTH_SCOPE.SHARED : TOOL_AUTH_SCOPE.NONE;
}
