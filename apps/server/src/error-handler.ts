import { errorCodes, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import { ParserRuleConflictError } from '@listening/runtime';
import { ProviderError } from '@listening/providers';
import { SafeFetchError } from '@listening/sources';
import { HttpFailure } from './http-failure.js';
import { RequestStopped } from './request-scope.js';

const fastifyErrorCodes = new Set(Object.keys(errorCodes));

export interface UnhandledRequestLog {
  event: 'unhandled_request_error';
  errorId: string;
  requestId: string;
  method: string;
  path: string;
  name: string;
  message: string;
  stack?: string;
  cause?: string;
}

export function registerErrorHandler(
  server: FastifyInstance,
  log: (entry: UnhandledRequestLog) => void = (entry) => console.error(JSON.stringify(entry)),
): void {
  server.setErrorHandler((error, request, reply) => {
    if (reply.raw.destroyed) return;
    if (sendKnownError(error, request, reply)) return;
    const errorId = randomUUID();
    log({
      event: 'unhandled_request_error',
      errorId,
      requestId: request.id,
      method: request.method,
      path: request.url.split('?')[0],
      name: error instanceof Error ? error.name : typeof error,
      message: redact(error instanceof Error ? error.message : String(error)),
      ...(error instanceof Error && error.stack ? { stack: redact(error.stack) } : {}),
      ...(error instanceof Error && error.cause !== undefined
        ? {
            cause: redact(
              error.cause instanceof Error
                ? (error.cause.stack ?? error.cause.message)
                : String(error.cause),
            ),
          }
        : {}),
    });
    reply.code(500).send({
      error: {
        code: 'internal_error',
        message: `服务处理失败，请稍后重试。如需反馈，请提供错误编号 ${errorId}。`,
        errorId,
      },
      requestId: request.id,
    });
  });
}

function sendKnownError(error: unknown, request: FastifyRequest, reply: FastifyReply): boolean {
  const send = (status: number, code: string, message: string, details?: unknown) => {
    reply.code(status).send({
      error: { code, message, ...(details === undefined ? {} : { details }) },
      requestId: request.id,
    });
    return true;
  };
  if (error instanceof RequestStopped) return send(error.statusCode, error.code, error.message);
  if (error instanceof HttpFailure) return send(error.status, 'request_failed', error.message);
  if (error instanceof z.ZodError)
    return send(
      400,
      'validation_error',
      '请求参数不正确：' +
        error.issues.map((issue) => issue.path.join('.') + ' ' + issue.message).join('；'),
    );
  if (error instanceof ParserRuleConflictError)
    return send(409, 'conflict', '解析规则已变化，请刷新后重试。', {
      ruleId: error.ruleId,
      currentVersion: error.currentVersion,
    });
  if (error instanceof DomainError) {
    const status = error.code === 'not_found' ? 404 : error.code === 'validation_error' ? 400 : 409;
    return send(status, error.code, error.message, error.details);
  }
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return send(504, 'upstream_timeout', '服务响应超时，已停止。请稍后重试。');
  if (error instanceof SafeFetchError) {
    const upstream = ['timeout', 'network', 'http_status'].includes(error.kind);
    const status = error.kind === 'timeout' ? 504 : upstream ? 502 : 400;
    const message =
      error.kind === 'timeout'
        ? '来源网站响应超时，已停止。请稍后重试。'
        : upstream
          ? `来源网站暂时无法访问${error.status ? `（HTTP ${error.status}）` : ''}，请检查链接或网络后重试。`
          : error.kind === 'response_too_large'
            ? '来源文件超过大小限制，请缩小文件后重试。'
            : '来源链接不符合访问要求，请使用允许的公开 HTTPS 链接。';
    return send(status, 'source_' + error.kind, message);
  }
  if (error instanceof ProviderError) return sendProviderError(error, send);
  if (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    fastifyErrorCodes.has(error.code) &&
    'statusCode' in error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  )
    return send(error.statusCode, 'validation_error', '请求参数或文件不符合要求，请检查后重试。');
  return false;
}

function sendProviderError(
  error: ProviderError,
  send: (status: number, code: string, message: string) => boolean,
): boolean {
  const timeout = error.kind === 'timeout' || error.status === 408 || error.status === 504;
  const configuration = error.kind === 'configuration';
  const message = timeout
    ? '模型服务响应超时，已停止本次请求。请稍后重试，或在设置中测试服务连接。'
    : configuration
      ? '尚未正确配置模型服务，请在设置中填写地址、密钥和支持图片输入的模型。'
      : error.kind === 'invalid_response'
        ? '模型返回的格式不正确，请使用支持图片输入和 JSON 输出的模型后重试。'
        : error.kind === 'unsupported_capability' || error.status === 400 || error.status === 415
          ? '模型拒绝了请求或不支持图片输入，请在设置中更换支持图片和 JSON 输出的模型。'
          : error.status === 401 || error.status === 403
            ? '模型服务认证失败，请在设置中检查密钥和模型访问权限。'
            : `模型服务暂时不可用${error.status ? `（HTTP ${error.status}）` : ''}，请检查服务地址或稍后重试。`;
  return send(
    timeout ? 504 : configuration ? 422 : 502,
    timeout
      ? 'provider_timeout'
      : configuration
        ? 'provider_configuration'
        : error.kind === 'invalid_response'
          ? 'invalid_response'
          : 'provider_unavailable',
    message,
  );
}

function redact(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s"']+/giu, 'Bearer [已隐藏]')
    .replace(
      /(\b(?:api[-_]?key|access[-_]?token|authorization|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/giu,
      '$1[已隐藏]',
    )
    .replace(/(https?:\/\/)[^/\s@]+@/giu, '$1[已隐藏]@');
}
