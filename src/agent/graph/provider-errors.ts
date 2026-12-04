export type ProviderErrorCode =
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'CONNECTION_FAILED'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_CREDITS_EXHAUSTED'
  | 'UNSUPPORTED_MODEL_PARAMETER'
  | 'MODEL_CONFIGURATION_FAILED';

export type AgentErrorCategory =
  | ProviderErrorCode
  | 'INVALID_MODEL_OUTPUT'
  | 'OUTPUT_TRUNCATED'
  | 'TOOL_EXECUTION_FAILED'
  | 'TOOL_CATALOG_FAILED'
  | 'ROUTER_FAILED'
  | 'PRIVACY_BLOCKED'
  | 'MASKING_FAILED'
  | 'INVALID_PRIVACY_REFERENCE'
  | 'EVIDENCE_VALIDATION_FAILED'
  | 'INTERNAL_ERROR';

const AGENT_ERROR_POLICY: Record<AgentErrorCategory, { retryable: boolean }> = {
  RATE_LIMITED: { retryable: true }, QUOTA_EXCEEDED: { retryable: false },
  CONNECTION_FAILED: { retryable: true }, MODEL_UNAVAILABLE: { retryable: false },
  TIMEOUT: { retryable: true }, PROVIDER_UNAVAILABLE: { retryable: true },
  PROVIDER_AUTH_FAILED: { retryable: false }, PROVIDER_CREDITS_EXHAUSTED: { retryable: false },
  UNSUPPORTED_MODEL_PARAMETER: { retryable: false }, MODEL_CONFIGURATION_FAILED: { retryable: false },
  INVALID_MODEL_OUTPUT: { retryable: false }, OUTPUT_TRUNCATED: { retryable: false },
  TOOL_EXECUTION_FAILED: { retryable: false }, TOOL_CATALOG_FAILED: { retryable: false }, ROUTER_FAILED: { retryable: false },
  PRIVACY_BLOCKED: { retryable: false }, MASKING_FAILED: { retryable: false },
  INVALID_PRIVACY_REFERENCE: { retryable: false }, EVIDENCE_VALIDATION_FAILED: { retryable: false },
  INTERNAL_ERROR: { retryable: false },
};
const AGENT_ERROR_CATEGORIES = new Set(Object.keys(AGENT_ERROR_POLICY));
const PROVIDER_RETRYABLE_CODES = new Set<ProviderErrorCode>(
  Object.entries(AGENT_ERROR_POLICY).filter(([, policy]) => policy.retryable).map(([code]) => code as ProviderErrorCode),
);

export interface SafeProviderFailure {
  code: ProviderErrorCode;
  retryable: boolean;
  retryAfterMs?: number;
  httpStatus: number;
}

export interface SafeProviderClientResponse {
  statusCode: number;
  body: { code: ProviderErrorCode; message: string; retryable: boolean; retryAfterMs?: number };
}

export class ProviderRequestFailure extends Error {
  readonly safe: SafeProviderFailure;
  constructor(safe: SafeProviderFailure) {
    super(safe.code);
    this.name = 'ProviderRequestFailure';
    this.safe = safe;
  }
}

export class AgentRequestFailure extends Error {
  constructor(
    readonly category: AgentErrorCategory,
    readonly context: {
      requestId?: string;
      retryable?: boolean;
      retryAfterMs?: number;
      telemetry?: Record<string, number>;
    } = {},
  ) {
    super(category);
    this.name = 'AgentRequestFailure';
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function errorChain(
  value: unknown,
  depth = 0,
  output: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  const current = record(value);
  if (!current || depth > 5 || output.includes(current)) return output;
  output.push(current);
  const errors = Array.isArray(current.errors) ? current.errors : [];
  for (const nested of [current.cause, current.lastError, record(current.data)?.error, ...errors.slice(-1)])
    errorChain(nested, depth + 1, output);
  return output;
}

/** Return only a bounded HTTP status from an error chain for server diagnostics. */
export function safeUpstreamHttpStatus(value: unknown): number | undefined {
  const owner = errorChain(value).find((item) => Number.isFinite(Number(item.statusCode ?? item.status)));
  const status = Number(owner?.statusCode ?? owner?.status);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

/** Return only machine identifiers from known provider error fields; never return message/body text. */
export function safeProviderErrorIdentifiers(value: unknown): {
  code?: string;
  type?: string;
  parameter?: string;
} {
  const queue: unknown[] = [...errorChain(value), ...errorChain(value).flatMap(providerPayload)];
  const result: { code?: string; type?: string; parameter?: string } = {};
  const visited = new Set<object>();
  for (let index = 0; index < queue.length && index < 100; index++) {
    const item = record(queue[index]);
    if (!item || visited.has(item)) continue;
    visited.add(item);
    for (const key of ['error', 'details', 'response']) {
      const nested = item[key];
      if (Array.isArray(nested)) queue.push(...nested.slice(0, 20));
      else if (nested && typeof nested === 'object') queue.push(nested);
    }
    const identifier = (candidate: unknown) =>
      typeof candidate === 'string' && /^[a-z][a-z0-9_-]{0,63}$/i.test(candidate)
        ? candidate.toLowerCase()
        : undefined;
    result.code ??= identifier(item.code);
    result.type ??= identifier(item.type);
    result.parameter ??= identifier(item.param ?? item.parameter);
  }
  return result;
}

function responseHeader(error: Record<string, unknown>, name: string): string | undefined {
  const candidates = [error.responseHeaders, error.headers, record(error.response)?.headers];
  for (const candidate of candidates) {
    if (candidate && typeof (candidate as { get?: unknown }).get === 'function') {
      const found = (candidate as { get: (key: string) => unknown }).get(name);
      if (typeof found === 'string') return found;
    }
    const headers = record(candidate);
    if (!headers) continue;
    const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (value && typeof (value as { get?: unknown }).get === 'function') {
      const found = (value as { get: (key: string) => unknown }).get(name);
      if (typeof found === 'string') return found;
    }
  }
  return undefined;
}

function retryAfterMs(error: Record<string, unknown>, now: number): number | undefined {
  const raw = responseHeader(error, 'retry-after');
  if (!raw || raw.length > 100) return undefined;
  const seconds = Number(raw);
  const parsed = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Date.parse(raw) - now;
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.min(Math.round(parsed), 86_400_000);
}

function providerPayload(error: Record<string, unknown>): unknown[] {
  const values: unknown[] = [];
  for (const key of ['responseBody', 'body', 'data']) {
    const value = error[key];
    if (typeof value === 'string' && value.length <= 100_000) {
      try {
        values.push(JSON.parse(value));
      } catch {
        /* provider payload is not JSON */
      }
    } else if (value && typeof value === 'object') values.push(value);
  }
  return values;
}

function quotaDetails(chain: Record<string, unknown>[]): {
  exhausted: boolean;
  temporary: boolean;
  retryAfterMs?: number;
} {
  const queue = chain.flatMap(providerPayload);
  let exhausted = false;
  let temporary = false;
  let retryAfter: number | undefined;
  for (let index = 0; index < queue.length && index < 500; index++) {
    const item = record(queue[index]);
    if (!item) continue;
    let marker = '';
    try {
      marker = JSON.stringify(item).toLowerCase();
    } catch {
      /* ignore cyclic SDK error internals */
    }
    if (/requestsperday|per_day|daily.?quota|quota.?exceeded|quota.?exhausted/i.test(marker))
      exhausted = true;
    if (/per_minute|perminute|per_second|persecond|requests.?per.?minute|rate_limit_exceeded/i.test(marker))
      temporary = true;
    const details = Array.isArray(item.details) ? item.details : [];
    for (const detail of details) {
      const entry = record(detail);
      if (!entry) continue;
      const type = String(entry['@type'] ?? '');
      if (type.endsWith('RetryInfo') && typeof entry.retryDelay === 'string') {
        const match = /^(\d+(?:\.\d+)?)(s|ms)$/i.exec(entry.retryDelay);
        if (match)
          retryAfter = Math.max(
            retryAfter ?? 0,
            Math.min(86_400_000, Math.ceil(Number(match[1]) * (match[2]!.toLowerCase() === 's' ? 1000 : 1))),
          );
      }
      queue.push(entry);
    }
    for (const [key, value] of Object.entries(item)) {
      if (/(retryinfo|retrydelay)/i.test(key) && typeof value === 'string') {
        const match = /^(\d+(?:\.\d+)?)(s|ms)$/i.exec(value);
        if (match)
          retryAfter = Math.max(
            retryAfter ?? 0,
            Math.min(86_400_000, Math.ceil(Number(match[1]) * (match[2]!.toLowerCase() === 's' ? 1000 : 1))),
          );
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) queue.push(value);
    }
  }
  return { exhausted, temporary, ...(retryAfter !== undefined ? { retryAfterMs: retryAfter } : {}) };
}

/** Extracts only status and retry metadata. Never copies provider messages or bodies. */
export function classifyProviderError(value: unknown, now = Date.now()): SafeProviderFailure | undefined {
  const chain = errorChain(value);
  if (!chain.length) return undefined;
  const statusOwner = chain.find((item) => Number.isFinite(Number(item.statusCode ?? item.status)));
  const status = Number(statusOwner?.statusCode ?? statusOwner?.status);
  const codes = chain.map((item) => String(item.code ?? ''));
  const marker = chain
    .flatMap(providerPayload)
    .map((item) => {
      try {
        return JSON.stringify(item).toLowerCase();
      } catch {
        return '';
      }
    })
    .join(' ');
  const name = String(
    chain
      .map((item) => item.name)
      .find((item) => typeof item === 'string' && /timeout|timed.?out/i.test(item)) ??
      chain[0]?.name ??
      '',
  );
  const timeout =
    /timeout|timed.?out/i.test(name) ||
    chain.some((item) => /request_timeout|timeout|timed.?out/i.test(String(item.message ?? ''))) ||
    codes.some((code) => ['ETIMEDOUT', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code));
  const connection =
    codes.some((code) =>
      [
        'ECONNREFUSED',
        'ECONNRESET',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'ENOTFOUND',
        'EAI_AGAIN',
        'UND_ERR_CONNECT',
        'UND_ERR_SOCKET',
      ].includes(code),
    ) || chain.some((item) => item.name === 'TypeError' && /fetch failed/i.test(String(item.message ?? '')));
  const quota = quotaDetails(chain);
  const providerRetryAfter = chain.map((item) => retryAfterMs(item, now)).find((item) => item !== undefined);
  const resourceExhausted = /resource_exhausted/i.test(marker);
  const unsupportedParameter =
    status === 400 &&
    (/unsupported[_\s-]?(?:value|parameter|argument)/i.test(codes.join(' ')) ||
      /unsupported[_\s-]?(?:value|parameter|argument)/i.test(marker) ||
      ['reasoning_effort', 'response_format', 'temperature'].includes(
        safeProviderErrorIdentifiers(value).parameter ?? '',
      ));
  const exhaustedQuota =
    quota.exhausted ||
    (status === 429 &&
      ((quota.retryAfterMs ?? providerRetryAfter ?? 0) >= 3_600_000 ||
        (resourceExhausted && !quota.temporary)));
  let resultCode: ProviderErrorCode;
  let httpStatus: number;
  if (status === 401 || status === 403) {
    resultCode = 'PROVIDER_AUTH_FAILED';
    httpStatus = 502;
  } else if (status === 402) {
    resultCode = 'PROVIDER_CREDITS_EXHAUSTED';
    httpStatus = 503;
  } else if (
    status === 404 ||
    /model_not_found|model .*not found|model.*does not exist/i.test(`${codes.join(' ')} ${marker}`)
  ) {
    resultCode = 'MODEL_UNAVAILABLE';
    httpStatus = 503;
  } else if (unsupportedParameter) {
    resultCode = 'UNSUPPORTED_MODEL_PARAMETER';
    httpStatus = 502;
  } else if (status === 400 || status === 422) {
    resultCode = 'MODEL_CONFIGURATION_FAILED';
    httpStatus = 502;
  } else if (status === 429 && exhaustedQuota) {
    resultCode = 'QUOTA_EXCEEDED';
    httpStatus = 429;
  } else if (status === 429) {
    resultCode = 'RATE_LIMITED';
    httpStatus = 429;
  } else if (timeout || status === 408 || status === 504) {
    resultCode = 'TIMEOUT';
    httpStatus = 504;
  } else if (connection) {
    resultCode = 'CONNECTION_FAILED';
    httpStatus = 503;
  } else if (
    status >= 500 ||
    status === 425 ||
    status === 0 ||
    (!Number.isFinite(status) && chain.some((item) => item.isRetryable === true))
  ) {
    resultCode = 'PROVIDER_UNAVAILABLE';
    httpStatus = 503;
  } else return undefined;
  const retryable = PROVIDER_RETRYABLE_CODES.has(resultCode);
  const retryAfter = quota.retryAfterMs ?? providerRetryAfter;
  return {
    code: resultCode,
    retryable,
    httpStatus,
    ...(retryAfter !== undefined ? { retryAfterMs: retryAfter } : {}),
  };
}

export async function withProviderRetry<T>(
  operation: (signal?: AbortSignal, onProgress?: () => void) => Promise<T>,
  options: {
    maxRetries?: number;
    timeoutMs?: number;
    firstTokenTimeoutMs?: number;
    idleTimeoutMs?: number;
    signal?: AbortSignal;
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
    now?: () => number;
    shouldRetry?: (failure: SafeProviderFailure) => boolean;
    onRetry?: (failure: SafeProviderFailure) => Promise<void>;
    onFailure?: (
      failure: SafeProviderFailure,
      timeoutSource?: 'request-deadline' | 'first-token' | 'idle' | 'stage-deadline' | 'provider',
    ) => Promise<void>;
  } = {},
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(1, options.maxRetries ?? 1));
  const timeoutMs = Math.max(1, Math.min(600_000, options.timeoutMs ?? 60_000));
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('REQUEST_ABORTED');
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const idleController = new AbortController();
    const signal = AbortSignal.any([
      timeoutSignal,
      idleController.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    let progressObserved = false;
    let onAbort: (() => void) | undefined;
    let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = () =>
      Object.assign(new Error('Provider stream timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' });
    if (options.firstTokenTimeoutMs !== undefined && options.idleTimeoutMs !== undefined) {
      inactivityTimer = setTimeout(
        () => idleController.abort(timeoutError()),
        Math.max(1, options.firstTokenTimeoutMs),
      );
    }
    const onProgress = () => {
      progressObserved = true;
      if (options.idleTimeoutMs === undefined || idleController.signal.aborted) return;
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(
        () => idleController.abort(timeoutError()),
        Math.max(1, options.idleTimeoutMs),
      );
    };
    try {
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(
            options.signal?.aborted
              ? (options.signal.reason ?? new Error('REQUEST_ABORTED'))
              : Object.assign(new Error('Provider request timed out'), {
                  name: 'TimeoutError',
                  code: 'ETIMEDOUT',
                }),
          );
        signal.addEventListener('abort', onAbort, { once: true });
      });
      return await Promise.race([Promise.resolve().then(() => operation(signal, onProgress)), aborted]);
    } catch (error) {
      const timeoutSource = options.signal?.aborted
        ? 'request-deadline'
        : idleController.signal.aborted
          ? progressObserved
            ? 'idle'
            : 'first-token'
          : timeoutSignal.aborted
            ? 'stage-deadline'
            : 'provider';
      if (options.signal?.aborted) {
        const reason = options.signal.reason ?? error;
        const abortedFailure = classifyProviderError(reason, options.now?.() ?? Date.now());
        if (abortedFailure?.code === 'TIMEOUT') {
          await options.onFailure?.(abortedFailure, timeoutSource);
          throw new ProviderRequestFailure(abortedFailure);
        }
        throw reason;
      }
      const safe = classifyProviderError(error, options.now?.() ?? Date.now());
      if (!safe) throw error;
      await options.onFailure?.(safe, safe.code === 'TIMEOUT' ? timeoutSource : undefined);
      if (
        !safe.retryable ||
        options.shouldRetry?.(safe) === false ||
        attempt >= maxRetries ||
        (safe.retryAfterMs ?? 0) > 2_000
      )
        throw new ProviderRequestFailure(safe);
      const exponential = Math.min(4_000, 250 * 2 ** attempt);
      const jittered = Math.round(exponential * (0.5 + Math.max(0, Math.min(1, random()))));
      const delay = safe.retryAfterMs === undefined ? jittered : Math.max(jittered, safe.retryAfterMs);
      await options.onRetry?.(safe);
      const boundedDelay = Math.min(delay, 2_000);
      if (!options.signal) await sleep(boundedDelay);
      else if (options.sleep) {
        if (options.signal.aborted) throw options.signal.reason ?? new Error('REQUEST_ABORTED');
        let onAbort: (() => void) | undefined;
        try {
          await Promise.race([
            sleep(boundedDelay),
            new Promise<never>((_, reject) => {
              onAbort = () => reject(options.signal!.reason ?? new Error('REQUEST_ABORTED'));
              options.signal!.addEventListener('abort', onAbort, { once: true });
            }),
          ]);
        } finally {
          if (onAbort) options.signal.removeEventListener('abort', onAbort);
        }
      } else {
        await new Promise<void>((resolve, reject) => {
          if (options.signal!.aborted) {
            reject(options.signal!.reason ?? new Error('REQUEST_ABORTED'));
            return;
          }
          const timer = setTimeout(() => {
            options.signal!.removeEventListener('abort', onAbort);
            resolve();
          }, boundedDelay);
          const onAbort = () => {
            clearTimeout(timer);
            options.signal!.removeEventListener('abort', onAbort);
            reject(options.signal!.reason ?? new Error('REQUEST_ABORTED'));
          };
          options.signal!.addEventListener('abort', onAbort, { once: true });
        });
      }
    } finally {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
}

export function safeProviderFailure(value: unknown): SafeProviderFailure | undefined {
  if (value instanceof ProviderRequestFailure) return value.safe;
  // Framework execution layers can serialize errors and remove their prototype.
  // Restore only our allowlisted public metadata, never provider response text.
  for (const error of errorChain(value)) {
    const safe = record(error.safe);
    if (error.name !== 'ProviderRequestFailure' || !safe) continue;
    const statuses: Record<string, number> = {
      RATE_LIMITED: 429,
      QUOTA_EXCEEDED: 429,
      MODEL_UNAVAILABLE: 503,
      CONNECTION_FAILED: 503,
      TIMEOUT: 504,
      PROVIDER_UNAVAILABLE: 503,
      PROVIDER_AUTH_FAILED: 401,
      PROVIDER_CREDITS_EXHAUSTED: 402,
      UNSUPPORTED_MODEL_PARAMETER: 502,
      MODEL_CONFIGURATION_FAILED: 502,
    };
    const status = statuses[String(safe.code)];
    if (!status) continue;
    const restored = classifyProviderError({ statusCode: status });
    if (!restored) continue;
    if (safe.code === 'QUOTA_EXCEEDED')
      return { ...restored, code: 'QUOTA_EXCEEDED', retryable: false, httpStatus: 429 };
    if (safe.code === 'MODEL_UNAVAILABLE')
      return { ...restored, code: 'MODEL_UNAVAILABLE', retryable: false, httpStatus: 503 };
    if (safe.code === 'CONNECTION_FAILED')
      return { ...restored, code: 'CONNECTION_FAILED', retryable: true, httpStatus: 503 };
    if (safe.code === 'TIMEOUT') return { ...restored, code: 'TIMEOUT', retryable: true, httpStatus: 504 };
    if (safe.code === 'PROVIDER_UNAVAILABLE')
      return { ...restored, code: 'PROVIDER_UNAVAILABLE', retryable: true, httpStatus: 503 };
    if (safe.code === 'UNSUPPORTED_MODEL_PARAMETER')
      return { ...restored, code: 'UNSUPPORTED_MODEL_PARAMETER', retryable: false, httpStatus: 502 };
    if (safe.code === 'MODEL_CONFIGURATION_FAILED')
      return { ...restored, code: 'MODEL_CONFIGURATION_FAILED', retryable: false, httpStatus: 502 };
    const retry = safe.retryAfterMs;
    return {
      ...restored,
      ...(typeof retry === 'number' && Number.isFinite(retry) && retry >= 0
        ? { retryAfterMs: Math.min(60000, Math.round(retry)) }
        : {}),
    };
  }
  return classifyProviderError(value);
}

export function safeAgentFailure(value: unknown):
  | {
      code: AgentErrorCategory;
      retryable: boolean;
      retryAfterMs?: number;
      requestId?: string;
      telemetry?: Record<string, number>;
    }
  | undefined {
  if (value instanceof AgentRequestFailure)
    return {
      code: value.category,
      retryable: value.context.retryable ?? AGENT_ERROR_POLICY[value.category].retryable,
      ...(value.context.retryAfterMs !== undefined ? { retryAfterMs: value.context.retryAfterMs } : {}),
      ...(value.context.requestId ? { requestId: value.context.requestId } : {}),
      ...(value.context.telemetry ? { telemetry: value.context.telemetry } : {}),
    };
  for (const error of errorChain(value)) {
    if (error.name === 'CustomToolError' && typeof error.category === 'string')
      return { code: 'TOOL_EXECUTION_FAILED', retryable: false };
    if (error.name === 'AgentRequestFailure' && AGENT_ERROR_CATEGORIES.has(String(error.category))) {
      const context = record(error.context);
      const category = error.category as AgentErrorCategory;
      return {
        code: category,
        retryable: context?.retryable === true || (context?.retryable === undefined && AGENT_ERROR_POLICY[category].retryable),
        ...(typeof context?.retryAfterMs === 'number' ? { retryAfterMs: context.retryAfterMs } : {}),
        ...(typeof context?.requestId === 'string' ? { requestId: context.requestId } : {}),
        ...(record(context?.telemetry)
          ? { telemetry: record(context?.telemetry) as Record<string, number> }
          : {}),
      };
    }
    if (['ACTIVE_MODEL_UNAVAILABLE', 'FALLBACK_MODEL_UNAVAILABLE'].includes(String(error.message)))
      return { code: 'MODEL_UNAVAILABLE', retryable: false };
    if (String(error.message) === 'PRIVACY_REQUEST_BLOCKED')
      return { code: 'PRIVACY_BLOCKED', retryable: false };
    if (String(error.message) === 'PRIVACY_MASKING_FAILED')
      return { code: 'MASKING_FAILED', retryable: false };
    if (String(error.message) === 'INVALID_PRIVACY_REFERENCE')
      return { code: 'INVALID_PRIVACY_REFERENCE', retryable: false };
    if (String(error.message) === 'EVIDENCE_PACKAGE_INVALID')
      return { code: 'EVIDENCE_VALIDATION_FAILED', retryable: false };
    if (['ANSWER_GENERATION_INVALID', 'ROUTING_DECISION_INVALID'].includes(String(error.message)))
      return { code: 'INVALID_MODEL_OUTPUT', retryable: false };
    if (String(error.message) === 'REQUEST_TIMEOUT') return { code: 'TIMEOUT', retryable: false };
    if (String(error.message) === 'MODEL_STREAM_FAILED')
      return { code: 'CONNECTION_FAILED', retryable: true };
  }
  const provider = safeProviderFailure(value);
  return provider
    ? {
        code: provider.code,
        retryable: provider.retryable,
        ...(provider.retryAfterMs !== undefined ? { retryAfterMs: provider.retryAfterMs } : {}),
      }
    : undefined;
}

export function safeAgentErrorMessage(code: AgentErrorCategory): string {
  const messages: Record<AgentErrorCategory, string> = {
    QUOTA_EXCEEDED: 'The selected AI provider has exhausted its quota. Try again after it resets.',
    RATE_LIMITED: 'The selected AI provider is temporarily rate limiting requests. Please retry shortly.',
    TIMEOUT: 'The selected model did not respond before the request timeout.',
    CONNECTION_FAILED:
      'Could not connect to the selected AI provider. Check that it is reachable and try again.',
    MODEL_UNAVAILABLE: 'The selected model is unavailable. Check the selected model and provider.',
    INVALID_MODEL_OUTPUT: 'The model returned output that did not match the required format. Please retry.',
    OUTPUT_TRUNCATED:
      'The model response reached its output limit before the answer was complete. Narrow the request and try again.',
    TOOL_EXECUTION_FAILED: 'The selected capability could not be completed.',
    PROVIDER_UNAVAILABLE: 'The selected AI provider is temporarily unavailable. Please retry shortly.',
    PROVIDER_AUTH_FAILED: 'The selected AI provider rejected its configured credentials.',
    PROVIDER_CREDITS_EXHAUSTED: 'The selected AI provider has no available credits.',
    UNSUPPORTED_MODEL_PARAMETER:
      'The selected model does not support one of its configured parameters. Check its model settings.',
    MODEL_CONFIGURATION_FAILED:
      'The selected model rejected its configuration. Check the provider and structured output settings.',
    TOOL_CATALOG_FAILED: 'ICN AI could not load the available workspace capabilities. Please retry.',
    ROUTER_FAILED: 'ICN AI could not classify this request. Please retry.',
    PRIVACY_BLOCKED: 'Privacy policy blocked this request. The selected model was not changed and the protected evidence was not sent. Ask an authorized administrator to approve this specific source for this provider and disclosure purpose in Privacy & Data Protection settings, or choose a configured authorized alternative.',
    MASKING_FAILED: 'Privacy protection could not safely prepare this request, so it was not sent to the model.',
    INVALID_PRIVACY_REFERENCE: 'A protected value could not be safely validated, so the request was stopped.',
    EVIDENCE_VALIDATION_FAILED: 'The retrieved evidence did not pass authorization and provenance checks, so it was not used.',
    INTERNAL_ERROR: 'ICN AI could not complete this request because of an internal error.',
  };
  return messages[code];
}

export function safeProviderClientResponse(value: unknown): SafeProviderClientResponse | undefined {
  const failure = safeProviderFailure(value);
  if (!failure) return undefined;
  return {
    statusCode: failure.httpStatus,
    body: {
      code: failure.code,
      message: safeAgentErrorMessage(failure.code),
      retryable: failure.retryable,
      ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
    },
  };
}

export function safeAgentClientResponse(value: unknown) {
  const failure = safeAgentFailure(value);
  if (!failure) return undefined;
  const provider = safeProviderClientResponse(value);
  const statusCode =
    provider?.statusCode ??
    (failure.code === 'PRIVACY_BLOCKED' || failure.code === 'MASKING_FAILED' || failure.code === 'INVALID_PRIVACY_REFERENCE'
      ? 422
      : failure.code === 'EVIDENCE_VALIDATION_FAILED' || failure.code === 'INTERNAL_ERROR'
        ? 500
        : failure.code === 'TIMEOUT'
      ? 504
      : failure.code === 'RATE_LIMITED' || failure.code === 'QUOTA_EXCEEDED'
        ? 429
        : failure.code === 'TOOL_CATALOG_FAILED' || failure.code === 'MODEL_UNAVAILABLE'
          ? 503
        : 502);
  return {
    statusCode,
    body: {
      code: failure.code,
      message: safeAgentErrorMessage(failure.code),
      retryable: failure.retryable,
      ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
      ...('requestId' in failure && failure.requestId ? { requestId: failure.requestId } : {}),
    },
  };
}
