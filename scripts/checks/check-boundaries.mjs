import { readdir, readFile } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { build } = createRequire(new URL('../../extension/package.json', import.meta.url))('esbuild');

const sourceRoots = ['agent/src', 'extension/src', 'shared', 'connector'];

const inside = (file, dir) => file.startsWith(`${dir}/`);

const surfaces = ['sidepanel', 'background', 'content', 'settings', 'inproc'];

// WHY: ProviderAuth modules in inproc are shared with privileged extension pages (settings, sidepanel, background), never with content scripts.
const providerAuthInproc = new Set([
  'extension/src/inproc/shared.js',
  'extension/src/inproc/shared.ts',
  'extension/src/inproc/model-runtime.js',
  'extension/src/inproc/model-runtime.ts',
  'extension/src/inproc/codex-catalog.js',
  'extension/src/inproc/codex-catalog.ts',
  'extension/src/inproc/antigravity.js',
  'extension/src/inproc/antigravity.ts',
  'extension/src/inproc/ptt-dictation.js',
  'extension/src/inproc/ptt-dictation.ts',
]);

const extensionSurface = file => [...surfaces, 'shared'].find(area => inside(file, `extension/src/${area}`));

export function connectorFileViolations(files) {
  const normalized = files.map(f => f.split(path.sep).join('/')).filter(f => inside(f, 'connector'));
  const runtime = normalized.filter(f => /\.[cm]?[jt]sx?$/.test(f) && !/\.d\.[cm]?ts$/.test(f) && !f.endsWith('.sim.ts'));
  if (runtime.length !== 1 || runtime[0] !== 'connector/bys-connector.mjs') {
    return [`connector: expected single runtime script connector/bys-connector.mjs, found [${runtime.join(', ')}]`];
  }
  return [];
}

export async function dependencyViolations(rawFile, source) {
  const file = rawFile.split(path.sep).join('/');
  const result = await build({
    stdin: {
      contents: source,
      sourcefile: file,
      loader: file.endsWith('.tsx') ? 'tsx' : /\.[cm]?ts$/.test(file) ? 'ts' : 'js',
    },
    bundle: true,
    external: ['*'],
    write: false,
    metafile: true,
    platform: 'neutral',
    format: 'esm',
    logLevel: 'silent',
  });

  const violations = [];

  function check(specifier) {
    const target = specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) : null;
    const sourceSurface = extensionSurface(file);
    const targetSurface = target && extensionSurface(target);
    let reason;

    if (path.posix.isAbsolute(specifier) || path.win32.isAbsolute(specifier) || specifier.startsWith('file:')) reason = 'production imports must not depend on absolute machine paths';
    else if (inside(file, 'connector') && !isBuiltin(specifier)) reason = 'connector must remain zero-dependency and import only Node built-ins';
    else if (target && !inside(file, 'connector') && inside(target, 'connector')) reason = 'runtime packages must not import the standalone host connector script';
    else if (target && inside(file, 'shared') && !inside(target, 'shared')) reason = 'shared must not depend on host implementations';
    else if (target && inside(file, 'agent/src') && inside(target, 'extension')) reason = 'agent must communicate with extension through shared contracts';
    else if (target && inside(file, 'extension/src') && inside(target, 'agent')) reason = 'extension must communicate with agent through shared contracts';
    else if (inside(file, 'extension/src') && specifier.startsWith('@sideagent/agent')
      && !(inside(file, 'extension/src/inproc') && specifier === '@sideagent/agent/browser-core')) reason = 'extension may use only the browser core package API from inproc';
    else if (sourceSurface && targetSurface && surfaces.includes(targetSurface) && sourceSurface !== targetSurface
      && !(targetSurface === 'inproc' && sourceSurface !== 'content' && providerAuthInproc.has(target))) {
      reason = 'extension surfaces communicate through relay/contracts, not implementation imports';
    } else if (target && !sourceRoots.some(root => inside(target, root))) reason = 'production must not import tests, scripts or generated artifacts';
    else if ((inside(file, 'shared') || inside(file, 'extension/src')) && isBuiltin(specifier)) reason = 'Node-only implementation belongs in agent';

    if (reason) violations.push(`${file}: ${specifier} — ${reason}`);
  }

  for (const input of Object.values(result.metafile.inputs)) {
    for (const dependency of input.imports) check(dependency.path);
  }

  return violations;
}

async function filesUnder(directory) {
  const files = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== 'vendor') files.push(...await filesUnder(name));
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name) && !entry.name.endsWith('.sim.ts')) files.push(name);
  }

  return files;
}

export async function checkBoundaries(root) {
  const failures = [];
  const connectorFiles = [];
  let files = 0;

  for (const dir of sourceRoots) {
    for (const filename of await filesUnder(path.join(root, dir))) {
      files++;
      const rel = path.relative(root, filename).split(path.sep).join('/');
      if (inside(rel, 'connector')) connectorFiles.push(rel);
      failures.push(...await dependencyViolations(rel, await readFile(filename, 'utf8')));
    }
  }

  failures.push(...connectorFileViolations(connectorFiles));
  return { files, failures };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  checkBoundaries(root).then(result => {
    if (result.failures.length) {
      console.error(result.failures.join('\n'));
      process.exitCode = 1;
    } else console.log(`Architecture boundaries: ${result.files} production files passed.`);
  }, error => {
    console.error(error);
    process.exitCode = 1;
  });
}
