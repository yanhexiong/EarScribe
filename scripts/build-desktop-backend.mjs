import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { getTargetEvidenceAnalyzerVersion } from '../packages/runtime/src/target-evidence-version.mjs';

const pdfModule = 'pdfjs-dist/legacy/build/pdf.mjs';
const packagedPdfModule = '../assets/pdfjs/pdf.mjs';

export async function buildDesktopBackend(root, output) {
  const require = createRequire(join(root, 'package.json'));
  const jsdom = dirname(require.resolve('jsdom'));
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      'dist/server': 'apps/server/src/main.ts',
      'dist/worker': 'apps/worker/src/main.ts',
      'scripts/setup-export-documents': 'scripts/setup-export-documents.mjs',
    },
    outdir: output,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: 'eof',
    metafile: true,
    // Bundled CommonJS dependencies still use require for Node's built-ins.
    banner: {
      js: "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);",
    },
    define: {
      __LISTENING_STATIC_BACKEND__: 'true',
      __LISTENING_TARGET_EVIDENCE_ANALYZER_VERSION__: JSON.stringify(
        getTargetEvidenceAnalyzerVersion(root),
      ),
    },
    plugins: [desktopAssets(root, jsdom)],
  });

  for (const [file, { imports }] of Object.entries(result.metafile.outputs)) {
    for (const entry of imports) {
      if (entry.external && !isBuiltin(entry.path) && entry.path !== packagedPdfModule) {
        throw new Error(`Unbundled desktop dependency in ${file}: ${entry.path}`);
      }
    }
  }

  renameSync(
    join(output, 'scripts/setup-export-documents.js'),
    join(output, 'scripts/setup-export-documents.mjs'),
  );
  const dictionary = dirname(require.resolve('dictionary-en'));
  copyAssets(dictionary, output, 'dictionary-en', ['index.aff', 'index.dic', 'license']);

  const pdfBuild = dirname(require.resolve(pdfModule));
  copyAssets(pdfBuild, output, 'pdfjs', ['pdf.worker.mjs']);
  const pdfEntry = join(pdfBuild, 'pdf.mjs');
  // Node's PDF.js display build probes for native canvas on import. The desktop parser provides
  // DOMMatrix and only extracts text, so remove the canvas bootstrap and rendering dependency.
  const pdfSource = replaceRequired(
    readFileSync(pdfEntry, 'utf8'),
    /(?<=if \(isNodeJS\) \{\r?\n)  let canvas;\s+try \{[\s\S]*?require\("@napi-rs\/canvas"\);[\s\S]*?(?=^  if \(!globalThis\.navigator)/mu,
    '',
    pdfEntry,
  );
  writeFileSync(
    join(output, 'assets/pdfjs/pdf.mjs'),
    replaceRequired(
      pdfSource,
      /(?<=class NodeCanvasFactory extends BaseCanvasFactory \{\s+)_createCanvas\(width, height\) \{[\s\S]*?return canvas\.createCanvas\(width, height\);\s+\}/u,
      '_createCanvas() { throw new Error("This desktop PDF build supports text extraction only."); }',
      pdfEntry,
    ),
  );
  copyAssets(join(pdfBuild, '../..'), output, 'pdfjs', [
    'LICENSE',
    'cmaps',
    'iccs',
    'standard_fonts',
    'wasm',
  ]);
  writeDependencyNotices(root, output, result.metafile.inputs);
}

function desktopAssets(root, jsdom) {
  const style = join(jsdom, 'jsdom/living/css/helpers/computed-style.js');
  const xhr = join(jsdom, 'jsdom/living/xhr/XMLHttpRequest-impl.js');
  const utils = join(jsdom, 'jsdom/utils.js');
  return {
    name: 'desktop-runtime-assets',
    setup(build) {
      build.onResolve({ filter: /^dictionary-en$/ }, () => ({
        path: join(root, 'scripts/desktop-runtime/dictionary-en.mjs'),
      }));
      build.onResolve({ filter: /^pdfjs-dist\/legacy\/build\/pdf\.mjs$/ }, () => ({
        path: packagedPdfModule,
        external: true,
      }));
      build.onResolve({ filter: /^canvas$/ }, ({ importer }) => {
        if (importer === utils) return { path: 'canvas', namespace: 'desktop-dom' };
      });
      build.onLoad({ filter: /^canvas$/, namespace: 'desktop-dom' }, () => ({
        contents: 'module.exports = null;',
      }));
      build.onLoad({ filter: /(?:computed-style|XMLHttpRequest-impl)\.js$/ }, ({ path }) => {
        if (path === style) {
          const css = readFileSync(join(jsdom, 'jsdom/browser/default-stylesheet.css'), 'utf8');
          return {
            contents: replaceRequired(
              readFileSync(path, 'utf8'),
              /const defaultStyleSheet = fs\.readFileSync\(\s*path\.resolve\(__dirname, "\.\.\/\.\.\/\.\.\/browser\/default-stylesheet\.css"\),\s*\{ encoding: "utf-8" \}\s*\);/u,
              `const defaultStyleSheet = ${JSON.stringify(css)};`,
              path,
            ),
          };
        }
        if (path === xhr) {
          // Readability and HTML sanitizing never execute page scripts. Keep DOM/XHR initialization
          // working without jsdom's separate synchronous XHR worker, which requires a disk entry.
          return {
            contents: replaceRequired(
              readFileSync(path, 'utf8'),
              /const syncWorkerFile = require\.resolve\("\.\/xhr-sync-worker\.js"\);[\s\S]*?(?=^const SYNC_WORKER_TIMEOUT_MS)/mu,
              'let syncWorker = null;\nfunction getSyncWorker() { throw new Error("Sync XHR is disabled in the desktop article parser."); }\n',
              path,
            ),
          };
        }
      });
    },
  };
}

function replaceRequired(source, pattern, replacement, path) {
  if (!pattern.test(source)) throw new Error(`Review the desktop resource patch for ${path}`);
  return source.replace(pattern, () => replacement);
}

function writeDependencyNotices(root, output, inputs) {
  const directories = new Set();
  for (const file of Object.keys(inputs)) {
    const parts = file.split('/');
    const modules = parts.lastIndexOf('node_modules');
    if (modules < 0) continue;
    const scope = parts[modules + 1].startsWith('@');
    directories.add(join(root, ...parts.slice(0, modules + (scope ? 3 : 2))));
  }
  const notices = [...directories].map((directory) => {
    const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const licenses = readdirSync(directory, { withFileTypes: true })
      .filter(
        (file) =>
          file.isFile() && /^(?:licen[cs]e|copying|notice|unlicense)(?:$|[-_.])/iu.test(file.name),
      )
      .map((file) => file.name)
      .sort();
    return [
      `${name}@${version}`,
      ...licenses.map((file) => readFileSync(join(directory, file), 'utf8').trim()),
    ].join('\n\n');
  });
  writeFileSync(
    join(output, 'assets/THIRD_PARTY_NOTICES.txt'),
    notices.sort().join('\n\n---\n\n') + '\n',
  );
}

function copyAssets(source, output, directory, names) {
  const destination = join(output, 'assets', directory);
  mkdirSync(destination, { recursive: true });
  for (const name of names) {
    cpSync(join(source, name), join(destination, name), { recursive: true });
  }
}
