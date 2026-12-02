import ts from 'typescript';

const uiSource = /(?:^|\/)apps\/web\/src\/(?:pages|components|features)\//;
const serverSource =
  /(?:^|\/)(?:apps\/(?:server|worker)\/src|packages\/(?:runtime|materials|storage|sources|providers|platform)\/src)\//;
const platformSource = /(?:^|\/)packages\/platform\/src\/platform\.ts$/;
const osIdentifiers = new Set([
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'fchmodSync',
  'chmodSync',
  'chmod',
]);

function stringValue(node) {
  return ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) ? node.text : undefined;
}

function callName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression)) return stringValue(expression.argumentExpression);
}

export function findPlatformBoundaryViolations(path, source) {
  const normalized = path.replaceAll('\\', '/');
  const ui = uiSource.test(normalized);
  const backend = serverSource.test(normalized) && !platformSource.test(normalized);
  if ((!ui && !backend) || /\.(?:test|spec)\./.test(normalized)) return [];
  const tree = ts.createSourceFile(normalized, source, ts.ScriptTarget.Latest, true);
  const violations = [];
  const add = (node, message) => {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    violations.push({ line: line + 1, message });
  };
  function visit(node) {
    const value = stringValue(node);
    if (ui) {
      if (value && /\/api\/v1(?:\b|\/)/.test(value))
        add(node, 'UI hardcodes the API prefix; use ApiTransport');
      if (ts.isCallExpression(node) && ['fetch', 'fetchLocal'].includes(callName(node.expression)))
        add(node, 'UI makes a direct network request; use the typed API');
    }
    if (backend) {
      const identifier = ts.isIdentifier(node) ? node.text : value;
      if (osIdentifiers.has(identifier))
        add(node, `OS-specific ${identifier}; use @listening/platform`);
      if (ts.isCallExpression(node) && callName(node.expression) === 'join') {
        const parts = node.arguments.map(stringValue);
        if (
          parts.some(
            (part, index) =>
              (part === 'bin' && parts[index + 1] === 'python') ||
              (part === 'Scripts' && parts[index + 1] === 'python.exe'),
          )
        )
          add(node, 'Hard-coded venv executable; use venvPythonPath');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return violations;
}
