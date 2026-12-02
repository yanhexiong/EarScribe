export type TargetEvidenceAnalyzerVersionInputs = Readonly<{
  packageVersions: Readonly<Record<string, string>>;
  sourceContents: Readonly<Record<string, string>>;
}>;

export function readTargetEvidenceAnalyzerVersionInputs(
  rootDir?: string,
): TargetEvidenceAnalyzerVersionInputs;

export function computeTargetEvidenceAnalyzerVersion(
  inputs: TargetEvidenceAnalyzerVersionInputs,
): string;

export function getTargetEvidenceAnalyzerVersion(rootDir?: string): string;
