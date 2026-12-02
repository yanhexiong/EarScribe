import { describe, expect, it } from 'vitest';
import {
  computeTargetEvidenceAnalyzerVersion,
  getTargetEvidenceAnalyzerVersion,
  readTargetEvidenceAnalyzerVersionInputs,
} from './target-evidence-version.mjs';

describe('target evidence analyzer version', () => {
  it('is stable for the same installed versions and source contents', () => {
    const inputs = readTargetEvidenceAnalyzerVersionInputs();

    expect(computeTargetEvidenceAnalyzerVersion(inputs)).toBe(
      computeTargetEvidenceAnalyzerVersion(inputs),
    );
    expect(getTargetEvidenceAnalyzerVersion()).toBe(computeTargetEvidenceAnalyzerVersion(inputs));
  });

  it('changes when a linguistic dependency version changes', () => {
    const inputs = readTargetEvidenceAnalyzerVersionInputs();
    const original = computeTargetEvidenceAnalyzerVersion(inputs);
    const changed = computeTargetEvidenceAnalyzerVersion({
      ...inputs,
      packageVersions: {
        ...inputs.packageVersions,
        compromise: `${inputs.packageVersions.compromise}-changed`,
      },
    });

    expect(changed).not.toBe(original);
  });

  it('changes when target evidence source content changes', () => {
    const inputs = readTargetEvidenceAnalyzerVersionInputs();
    const original = computeTargetEvidenceAnalyzerVersion(inputs);
    const changed = computeTargetEvidenceAnalyzerVersion({
      ...inputs,
      sourceContents: {
        ...inputs.sourceContents,
        'packages/domain/src/target-evidence.ts': `${inputs.sourceContents['packages/domain/src/target-evidence.ts']}\n// changed`,
      },
    });

    expect(changed).not.toBe(original);
  });
});
