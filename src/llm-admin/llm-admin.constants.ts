export const LLM_PROVIDER = { OLLAMA: 'ollama', GOOGLE: 'google', OPENAI: 'openai', OPENROUTER: 'openrouter' } as const;
export const LLM_ROLE = { ROUTER: 'ROUTER', PLANNER: 'PLANNER', ANSWER: 'ANSWER' } as const;
export const LLM_ROLES = [LLM_ROLE.ROUTER, LLM_ROLE.PLANNER, LLM_ROLE.ANSWER] as const;
