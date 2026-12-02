import type { FastifyReply, FastifyRequest, HTTPMethods } from 'fastify';
import { openRequestScope, RequestStopped, type RequestScopePolicy } from './request-scope.js';

export type RoutePolicy = RequestScopePolicy;

export class BinaryRouteResponse {
  constructor(
    readonly body: Buffer,
    readonly contentType: string,
  ) {}
}

export type RouteRegistrar = (
  method: HTTPMethods,
  path: string,
  handler: (request: FastifyRequest) => unknown,
  policy?: RoutePolicy,
) => void;

export async function runRouteHandler<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  policy: RoutePolicy,
  handler: () => T | Promise<T>,
): Promise<T> {
  const scope = openRequestScope(request, reply, policy);
  try {
    scope.signal.throwIfAborted();
    return await handler();
  } catch (error) {
    if (
      scope.signal.aborted &&
      error instanceof Error &&
      error.name === 'AbortError' &&
      'code' in error &&
      error.code === 'ABORT_ERR' &&
      scope.signal.reason instanceof RequestStopped
    )
      throw scope.signal.reason;
    throw error;
  } finally {
    scope.close();
  }
}
