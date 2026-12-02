export interface CrossPackageSourceImport {
  specifier: string;
  targetUnit: string;
}

export function findCrossPackageSourceImports(
  importerPath: string,
  source: string,
): CrossPackageSourceImport[];

export function relativeWorkspacePath(root: string, path: string): string;
