const SENSITIVE_ARGUMENT_KEY = /(?:password|secret|token|authorization|cookie|api[_-]?key|credential|private[_-]?key)/i;

export function redactToolArguments(value: unknown, credential: string, depth = 0): unknown {
  if (typeof value === 'string')
    return value
      .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted]')
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,})\b/g, '[redacted]')
      .replace(credential ? new RegExp(credential.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : /$^/, '[redacted]');
  if (Array.isArray(value)) return depth < 8 ? value.map((item) => redactToolArguments(item, credential, depth + 1)) : '[redacted]';
  if (value && typeof value === 'object') {
    if (depth >= 8) return '[redacted]';
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, SENSITIVE_ARGUMENT_KEY.test(key) ? '[redacted]' : redactToolArguments(item, credential, depth + 1),
    ]));
  }
  return value;
}
