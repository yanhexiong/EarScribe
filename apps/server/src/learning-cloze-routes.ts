import { readClozeLearningLevel } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import type { ServerContext } from './server-context.js';

export function registerLearningClozeRoutes(route: RouteRegistrar, context: ServerContext): void {
  route('GET', '/learning/cloze-level', () => readClozeLearningLevel(context.runtime, 'local'));
}
