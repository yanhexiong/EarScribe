import type { FastifyRequest } from 'fastify';
import * as v from './validation.js';
import { HttpFailure } from './http-failure.js';
export const params = (r: FastifyRequest) => r.params as Record<string, string>;
export const query = (r: FastifyRequest) => r.query as Record<string, string | undefined>;
export const body = (r: FastifyRequest) => v.object.parse(r.body ?? {});
export const failure = (status: number, message: string): never => {
  throw new HttpFailure(status, message);
};
