import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

function workspaceUnit(path) {
  const parts = resolve(path).split(sep);
  for (let index = 0; index < parts.length - 2; index += 1) {
    if ((parts[index] === 'apps' || parts[index] === 'packages') && parts[index + 2] === 'src') {
      return { kind: parts[index], name: parts[index + 1] };
    }
  }
  return null;
}

function sourceSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier.text
      : null;
  }
  if (ts.isImportTypeNode(node)) {
    const argument = node.argument;
    return ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal)
      ? argument.literal.text
      : null;
  }
  if (ts.isCallExpression(node) && node.arguments.length === 1) {
    const argument = node.arguments[0];
    const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
    if ((isImport || isRequire) && ts.isStringLiteral(argument)) return argument.text;
  }
  return null;
}

export function findCrossPackageSourceImports(importerPath, source) {
  const importer = workspaceUnit(importerPath);
  if (!importer) return [];

  const sourceFile = ts.createSourceFile(
    importerPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    importerPath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const violations = [];
  const visit = (node) => {
    const specifier = sourceSpecifier(node);
    if (specifier?.startsWith('.')) {
      const targetPath = resolve(dirname(importerPath), specifier);
      const target = workspaceUnit(targetPath);
      if (target && (target.kind !== importer.kind || target.name !== importer.name))
        violations.push({ specifier, targetUnit: `${target.kind}/${target.name}` });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

export function relativeWorkspacePath(root, path) {
  return relative(root, path).split(sep).join('/');
}
