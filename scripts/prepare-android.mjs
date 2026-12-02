import { spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = join(root, 'apps', 'android');
const androidRoot = join(appRoot, 'android');
const buildToolsVersion = '36.0.0';
const wantsBuild = process.argv.includes('--build-debug');
const capEntry = join(appRoot, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: appRoot,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`);
}

function runCap(...args) {
  run(process.execPath, [capEntry, ...args]);
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function patchCleartextManifest() {
  const manifestPath = join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest = await readFile(manifestPath, 'utf8');
  const applicationTag = manifest.match(/<application\b[^>]*>/u)?.[0];
  if (!applicationTag) throw new Error('Generated Android manifest has no application element.');

  const nextApplicationTag = /android:usesCleartextTraffic="[^"]*"/u.test(applicationTag)
    ? applicationTag.replace(
        /android:usesCleartextTraffic="[^"]*"/u,
        'android:usesCleartextTraffic="false"',
      )
    : applicationTag.replace(/>$/u, ' android:usesCleartextTraffic="false">');
  manifest = manifest.replace(applicationTag, nextApplicationTag);
  await writeFile(manifestPath, manifest);
}

async function pinAndroidBuildTools() {
  const variablesPath = join(androidRoot, 'variables.gradle');
  let variables = await readFile(variablesPath, 'utf8');
  if (/buildToolsVersion\s*=/u.test(variables)) {
    variables = variables.replace(
      /buildToolsVersion\s*=\s*'[^']*'/u,
      `buildToolsVersion = '${buildToolsVersion}'`,
    );
  } else {
    const compileSdkLine = /(^\s*compileSdkVersion\s*=\s*36\s*$)/mu;
    if (!compileSdkLine.test(variables))
      throw new Error('Capacitor Android template changed its compileSdkVersion declaration.');
    variables = variables.replace(
      compileSdkLine,
      `$1\n    buildToolsVersion = '${buildToolsVersion}'`,
    );
  }
  await writeFile(variablesPath, variables);

  const appGradlePath = join(androidRoot, 'app', 'build.gradle');
  let appGradle = await readFile(appGradlePath, 'utf8');
  if (!/buildToolsVersion\s*=\s*rootProject\.ext\.buildToolsVersion/u.test(appGradle)) {
    const compileSdkLine = /(^\s*compileSdk\s*=\s*rootProject\.ext\.compileSdkVersion\s*$)/mu;
    if (!compileSdkLine.test(appGradle))
      throw new Error('Capacitor Android template changed its app compileSdk declaration.');
    appGradle = appGradle.replace(
      compileSdkLine,
      '$1\n    buildToolsVersion = rootProject.ext.buildToolsVersion',
    );
  }
  await writeFile(appGradlePath, appGradle);
}

async function overlayNativePlugin() {
  const javaRoot = join(androidRoot, 'app', 'src', 'main', 'java', 'com', 'yhx', 'listening');
  await mkdir(javaRoot, { recursive: true });
  await copyFile(join(appRoot, 'native', 'MainActivity.java'), join(javaRoot, 'MainActivity.java'));
  await copyFile(
    join(appRoot, 'native', 'ListeningPlatformPlugin.java'),
    join(javaRoot, 'ListeningPlatformPlugin.java'),
  );
}

function runGradleDebugBuild() {
  const wrapper =
    process.platform === 'win32' ? join(androidRoot, 'gradlew.bat') : join(androidRoot, 'gradlew');
  if (process.platform === 'win32') {
    const quotedWrapper = wrapper.replaceAll("'", "''");
    run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `& '${quotedWrapper}' assembleDebug`],
      { cwd: androidRoot },
    );
    return;
  }
  run(wrapper, ['assembleDebug'], { cwd: androidRoot });
}

async function main() {
  const webIndex = join(root, 'apps', 'web', 'dist', 'index.html');
  try {
    await readFile(webIndex);
  } catch {
    throw new Error('Build apps/web first so apps/web/dist/index.html exists.');
  }

  try {
    await access(capEntry);
  } catch {
    throw new Error(
      'Run pnpm install from the workspace root before preparing the Android project.',
    );
  }

  const generatedManifest = join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (await exists(generatedManifest)) runCap('sync', 'android');
  else runCap('add', 'android');

  await overlayNativePlugin();
  await patchCleartextManifest();
  await pinAndroidBuildTools();

  if (wantsBuild) runGradleDebugBuild();
  console.log('Android Capacitor project is synchronized with the reviewed native bridge overlay.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
