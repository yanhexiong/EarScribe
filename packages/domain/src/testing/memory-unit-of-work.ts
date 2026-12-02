import type { AppState, StateQuery, UnitOfWork } from '@listening/contracts';

/** A transactional in-memory adapter used by unit and port contract tests. */
export class MemoryUnitOfWork implements UnitOfWork {
  private state: AppState;

  constructor(initialState: AppState) {
    this.state = structuredClone(initialState);
  }

  read(): AppState {
    return structuredClone(this.state);
  }

  readFullSnapshot(): AppState {
    return structuredClone(this.state);
  }

  run<T>(operation: (state: AppState) => T): T {
    return this.runProjected(operation, undefined, (result) => result);
  }

  runProjected<Mutation, Result>(
    operation: (state: AppState) => Mutation,
    _scope: StateQuery | undefined,
    project: (mutation: Mutation) => Result,
  ): Result {
    const working = structuredClone(this.state);
    const result = operation(working);
    if (result instanceof Promise) throw new TypeError('UnitOfWork callbacks must be synchronous');
    const projected = project(result);
    if (projected instanceof Promise)
      throw new TypeError('UnitOfWork projections must be synchronous');
    this.state = working;
    return structuredClone(projected);
  }
}
