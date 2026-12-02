import type { LinguisticAnalyzerPort } from '@listening/domain';
import type { DerivedDefinition } from '@listening/storage';
import { createHistoryDefinition } from './history-index/index.js';
import { createStatisticsDefinition } from './statistics-projection.js';
import { createTargetEvidenceDefinition } from './target-evidence.js';

/** Builds the runtime's derived projection declarations in dependency order. */
export function createDerivedDefinitions(analyzer: LinguisticAnalyzerPort): DerivedDefinition[] {
  return [
    createTargetEvidenceDefinition(analyzer),
    createHistoryDefinition(analyzer),
    createStatisticsDefinition(analyzer),
  ];
}
