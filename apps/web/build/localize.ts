import { fileURLToPath } from 'node:url';
import MagicString from 'magic-string';
import ts from 'typescript';
import type { Plugin } from 'vite';
import { english } from '../src/i18n/english.ts';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url)).replaceAll('\\', '/');
const hookPath = sourceRoot + 'i18n/context.tsx';

const copyAttributes = new Set([
  'aria-label',
  'alt',
  'title',
  'placeholder',
  'label',
  'description',
  'subtitle',
  'hint',
  'eyebrow',
  'emptyText',
  'message',
  'statusText',
  'caption',
  'confirmLabel',
  'cancelLabel',
]);

function componentBlock(node: ts.Node): ts.Block | undefined {
  if (ts.isFunctionDeclaration(node) && /^[A-Z]/.test(node.name?.text ?? '')) {
    return node.body;
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name) &&
    /^[A-Z]/.test(node.parent.name.text) &&
    ts.isBlock(node.body)
  ) {
    return node.body;
  }
}

function jsxCopy(value: string) {
  const lines = value.split(/\r\n?|\n/u);
  return lines.reduce((result, line, index) => {
    let text = line.replace(/\t/g, ' ');
    if (index > 0) text = text.trimStart();
    if (index < lines.length - 1) text = text.trimEnd();
    if (!text) return result;
    return result ? result + ' ' + text : text;
  }, '');
}

interface Copy {
  node: ts.Node;
  key: string;
  values?: readonly ts.Expression[];
  braces: boolean;
}

// Restrict translation to fixed copy authored in JSX. Never translate control values,
// callback arguments, API values, or text collected from the user.
export function visitAuthoredCopy(
  file: ts.SourceFile,
  onCopy: (copy: Copy, block: ts.Block) => void,
) {
  function expression(node: ts.Expression, block: ts.Block) {
    if (ts.isStringLiteralLike(node)) onCopy({ node, key: node.text, braces: false }, block);
    if (ts.isTemplateExpression(node)) {
      let key = node.head.text;
      const values = node.templateSpans.map((span, index) => {
        key += '{' + index + '}' + span.literal.text;
        return span.expression;
      });
      onCopy({ node, key, values, braces: false }, block);
    }
    if (ts.isParenthesizedExpression(node)) expression(node.expression, block);
    if (ts.isConditionalExpression(node)) {
      expression(node.whenTrue, block);
      expression(node.whenFalse, block);
    }
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        expression(node.right, block);
      }
      if (
        [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
          node.operatorToken.kind,
        )
      ) {
        expression(node.left, block);
        expression(node.right, block);
      }
    }
  }

  function visit(node: ts.Node, scope?: ts.Block) {
    const block = componentBlock(node) ?? scope;
    if (block) {
      if (ts.isJsxText(node)) {
        onCopy({ node, key: jsxCopy(node.getFullText(file)), braces: true }, block);
      }
      if (ts.isJsxAttribute(node)) {
        const { initializer } = node;
        if (
          copyAttributes.has(node.name.getText(file)) &&
          initializer &&
          ts.isStringLiteral(initializer)
        ) {
          onCopy({ node: initializer, key: initializer.text, braces: true }, block);
        }
      }
      if (ts.isJsxExpression(node) && node.expression) {
        if (!ts.isJsxAttribute(node.parent) || copyAttributes.has(node.parent.name.getText(file))) {
          expression(node.expression, block);
        }
      }
    }
    node.forEachChild((child) => visit(child, block));
  }

  visit(file);
}

export function listeningCopy(): Plugin {
  return {
    name: 'listening-ui-copy',
    enforce: 'pre',
    transform(source, id) {
      if (
        !id.startsWith(sourceRoot) ||
        !id.endsWith('.tsx') ||
        id.startsWith(sourceRoot + 'i18n/')
      ) {
        return;
      }
      const file = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const edits = new MagicString(source);
      const blocks = new Set<ts.Block>();
      visitAuthoredCopy(file, ({ node, key, values, braces }, block) => {
        const trimmed = key.trim();
        if (!Object.hasOwn(english, trimmed)) return;
        const leading = key.slice(0, key.length - key.trimStart().length);
        const trailing = key.slice(key.trimEnd().length);
        const parts = [JSON.stringify(trimmed)];
        if (values)
          parts.push(
            'undefined',
            '[' + values.map((value) => value.getText(file)).join(', ') + ']',
          );
        let call = 'listeningCopy(' + parts.join(', ') + ')';
        if (leading || trailing)
          call = JSON.stringify(leading) + ' + ' + call + ' + ' + JSON.stringify(trailing);
        if (braces) call = '{' + call + '}';
        edits.overwrite(
          ts.isJsxText(node) ? node.getFullStart() : node.getStart(file),
          node.getEnd(),
          call,
        );
        blocks.add(block);
      });
      if (blocks.size === 0) return;
      edits.prepend(
        'import { useCopy as useListeningCopy } from ' + JSON.stringify(hookPath) + ';\n',
      );
      for (const block of blocks) {
        edits.appendLeft(
          block.getStart(file) + 1,
          '\n  const listeningCopy = useListeningCopy();\n',
        );
      }
      return { code: edits.toString(), map: edits.generateMap({ hires: true }) };
    },
  };
}
