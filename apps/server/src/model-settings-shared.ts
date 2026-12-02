import { DomainError } from '@listening/domain';
import type { ModelSettingsConfig } from '@listening/contracts';
import {
  ModelFeatureAssignmentError,
  getModelSettingsView,
  modelFeatureReferences,
  saveModelSettings,
  validateModelFeatureAssignments,
} from '@listening/runtime';

export function saveSettings(dir: string, settings: ModelSettingsConfig) {
  try {
    validateModelFeatureAssignments(settings);
  } catch (error) {
    if (error instanceof ModelFeatureAssignmentError)
      throw referencesConflict(error.message, error.references);
    throw error;
  }
  saveModelSettings(dir, settings);
  return getModelSettingsView(dir);
}

export function referencesConflict(
  message: string,
  references: ReturnType<typeof modelFeatureReferences>,
): DomainError {
  const unique = [...new Map(references.map((item) => [item.feature, item])).values()];
  return new DomainError('conflict', message, {
    features: unique.map((item) => ({
      feature: item.feature,
      label: item.label,
      inherited: item.inherited,
    })),
  });
}
