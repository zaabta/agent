export const appConfig = {
  name: import.meta.env.VITE_APP_NAME || 'SitePilot AI',

  apiBaseUrl:
    import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/$/, '') ||
    (import.meta.env.DEV ? '' : window.location.origin),

  direction: 'ltr' as const,
};
