import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const functions = [];
function scan(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) scan(path);
    else if (entry.name.endsWith('.ts') && !/\.(test|spec)\.ts$/u.test(entry.name)) {
      const source = ts.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      function visit(node) {
        if (ts.isFunctionLike(node) && node.body) {
          const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          const end = source.getLineAndCharacterOfPosition(node.end).line + 1;
          const name =
            node.name?.getText(source) ??
            (ts.isVariableDeclaration(node.parent)
              ? node.parent.name.getText(source)
              : '<callback>');
          functions.push({ file: relative(root, path), name, start, lines: end - start + 1 });
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
}
scan(join(root, 'apps/worker/src'));
functions.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
console.log(
  JSON.stringify(
    {
      convention: 'inclusive source lines, nested callbacks counted separately, tests excluded',
      longest: functions.slice(0, 10),
      over150: functions.filter((fn) => fn.lines > 150),
    },
    null,
    2,
  ),
);
