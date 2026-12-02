import type { TaskFailureDetails, TaskProgress } from '@listening/contracts';
import { readModelSettings } from './model-settings.js';
import { readNetworkProxySettings } from './network-proxy.js';

export type SanitizeTaskDiagnostic = (value: string) => string;

const redacted = '[redacted]';
const sensitiveField =
  'api[-_ ]?(?:key|token)|access[-_ ]?(?:key|token)|refresh[-_ ]?token|private[-_ ]?key|authorization|proxy[-_ ]?authorization|cookie|set[-_ ]?cookie|password|passwd|secret|token|signature|credentials?|client[-_ ]?secret';
const sensitiveAssignment = new RegExp(
  `(["']?\\b(?:[a-z\\d]{1,64}[-_]){0,6}(?:${sensitiveField})\\b["']?[ \\t]*[:=][ \\t]*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|(?:(?:Bearer|Basic)[ \\t]+)?[^\\s,;&}]+)`,
  'giu',
);

export function taskDiagnosticSanitizer(secrets: readonly string[] = []): SanitizeTaskDiagnostic {
  const variants = [
    ...new Set(
      secrets
        .filter(Boolean)
        .flatMap((secret) => [
          secret,
          encodeURIComponent(Buffer.from(secret).toString()),
          JSON.stringify(secret).slice(1, -1),
        ]),
    ),
  ].sort((a, b) => b.length - a.length);
  return (value) => {
    let safe = value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/\r\n?/gu, '\n');
    for (const secret of variants) safe = safe.replaceAll(secret, redacted);
    safe = safe
      .replace(/\b(?:data|file):[^\s<>"'`)]+/giu, redacted)
      .replace(/\b(?:https?|socks5h?|ftp):\/\/[^\s<>"'`]+/giu, (value) => {
        try {
          const url = new URL(value);
          return `${url.protocol}//${url.host}${url.pathname !== '/' || url.search || url.hash ? '/[redacted]' : ''}`;
        } catch {
          return redacted;
        }
      })
      .replace(/(\b(?:Set-Cookie|Cookie)[ \t]*:)[^\n]*/giu, `$1 ${redacted}`)
      .replace(sensitiveAssignment, `$1${redacted}`)
      .replace(/(\b(?:Bearer|Basic)[ \t]+)[^\s"',;]+/giu, `$1${redacted}`)
      .replace(/\b(?:sk-|hf_|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}/gu, redacted)
      .replace(/\b[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/gu, redacted)
      .replace(/\b[A-Za-z]:[\\/][^\r\n()"'<>]+[\\/](?=[^\\/\r\n()"'<>]+:\d+:\d+)/gu, '[path]/')
      .replace(/(?:\/Users\/|\/home\/)[^\s/]+/gu, '/[path]')
      .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '');
    return safe;
  };
}

export function configuredTaskDiagnosticSanitizer(dir: string): SanitizeTaskDiagnostic {
  const settings = readModelSettings(dir);
  const proxy = readNetworkProxySettings(dir);
  return taskDiagnosticSanitizer([
    ...settings.providers.map((provider) => provider.apiKey),
    settings.documentParser.apiKey,
    proxy.password,
  ]);
}

export function taskFailureDetails(
  value: unknown,
  fallback: { stage: string; at: string; message?: string },
  sanitize: SanitizeTaskDiagnostic,
): TaskFailureDetails {
  const error = isRecord(value) ? value : {};
  const code = [error.code, error.kind].find(
    (entry): entry is string =>
      typeof entry === 'string' && /^[a-z][a-z0-9_-]{0,63}$/iu.test(entry),
  );
  const result: TaskFailureDetails = {
    code: code && sanitize(code) === code ? code : 'task_failed',
    stage: sanitize(fallback.stage),
    message: sanitize(asText(error.message) ?? asText(value) ?? fallback.message ?? '任务失败'),
    at: fallback.at,
  };
  const causes = [];
  const visited = new Set([value]);
  let cause = error.cause;
  let stderr = asText(error.stderr) ?? asText(error.technicalDetail);
  while (cause != null && !visited.has(cause)) {
    visited.add(cause);
    const message = asText(cause) ?? (isRecord(cause) ? asText(cause.message) : undefined);
    if (message) causes.push(message);
    if (!stderr && isRecord(cause)) stderr = asText(cause.stderr) ?? asText(cause.technicalDetail);
    cause = isRecord(cause) ? cause.cause : undefined;
  }
  const stack = asText(error.stack);
  if (causes.length) result.cause = sanitize(causes.join('\n'));
  if (stderr) result.stderr = sanitize(stderr);
  if (stack) result.stack = sanitize(stack);
  return result;
}

export function sanitizeTaskProgress(
  progress: TaskProgress | undefined,
  sanitize: SanitizeTaskDiagnostic,
) {
  if (!progress) return undefined;
  return {
    ...progress,
    steps: progress.steps.map((step) => ({
      ...step,
      label: sanitize(step.label),
      ...(step.detail ? { detail: sanitize(step.detail) } : {}),
    })),
  };
}

export function taskErrorSummary(value: string, sanitize: SanitizeTaskDiagnostic): string {
  const firstLine = sanitize(value).trim().split('\n', 1)[0].replace(/\s+/gu, ' ');
  return firstLine.length > 220 ? `${firstLine.slice(0, 219)}…` : firstLine;
}

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (Buffer.isBuffer(value)) return value.toString('utf8') || undefined;
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object');
}
