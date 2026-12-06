import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { root } from './examples.mjs';
import { previewDefaults } from './preview-settings.mjs';
export const previewDirectory = path.join(root, 'apps/docs/public/previews');
export function checksum(value) {
  return createHash('sha256').update(value).digest('hex');
}
function tree(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.') && !entry.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .flatMap(entry => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory() ? tree(file) : [file];
    });
}
const groups = [
  ...['rzmps', 'ammo', 'jolt', 'rapier'].map(name => `packages/${name}/src/`),
  'examples/assets/',
  'examples/scenes/',
  'examples/utils/',
  'apps/demo/src/rendering/',
  'scripts/preview/',
];
const direct = [
  'apps/docs/scripts/generate-previews.mjs',
  'apps/docs/scripts/preview-settings.mjs',
  'apps/demo/vite.config.mjs',
  'apps/demo/preview.html',
  'scripts/browser/launch.utils.mjs',
  'scripts/config/browser.json',
  'package-lock.json',
];
const publishing = new Set(['benchmark.mjs', 'publish.mjs', 'publication.utils.mjs', 'createPreviewStore.mjs']);
const webglCapture = new Set([
  'capture.mjs',
  'harness.js',
  'audioCapture.mjs',
  'readback.utils.mjs',
  'media.mjs',
  'startVideoStream.mjs',
  'resolveScene.mjs',
  'build.mjs',
]);
const planning = new Set(['linux.mjs', 'readPreviewRevision.mjs', 'createPreviewPlanner.mjs']);
// TSL-only members of shared renderers. WebGL captures use their GLSL materials, so these members cannot affect them.
const webgpuOnlyMembers = new Map([
  ['packages/rzmps/src/rendering/renderers/VolumeRenderer.ts', new Set(['canSkipEmptySpace', 'sampleVolume'])],
]);
function orderedFiles(source) {
  const compare = (a, b) => {
    const left = a.split('/'),
      right = b.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const order = left[i].localeCompare(right[i], 'en');
      if (order) return order;
    }
    return left.length - right.length;
  };
  return [
    ...groups.flatMap(prefix =>
      source.files
        .filter(
          file =>
            file.startsWith(prefix) &&
            !file.split('/').some(part => part.startsWith('.')) &&
            !file.endsWith('.md') &&
            (!prefix.startsWith('scripts/preview') || !publishing.has(path.basename(file))),
        )
        .sort(compare),
    ),
    ...direct,
  ];
}
function relevant(file, backend) {
  if (file.startsWith('scripts/preview/')) {
    const name = path.basename(file);
    if (planning.has(name)) return false;
    if (backend === 'webgl' && !webglCapture.has(name)) return false;
  }
  if (
    backend === 'webgl' &&
    (file.includes('/gpu/') ||
      /^packages\/rzmps\/src\/modules\/(GasModule|GasSimulation|FLIPSimulation|FluidSimulation)/.test(file) ||
      file.endsWith('/createWebGPURenderer.js'))
  )
    return false;
  return true;
}
/** Keep backend-only regions out of WebGL identity, while retaining every shared executable change. */
function fingerprintBytes(file, bytes, backend) {
  if (['scripts/preview/harness.js', 'scripts/preview/startVideoStream.mjs'].includes(file) && backend === 'webgl')
    return bytes
      .toString()
      .replace(/^[ \t]*\/\/ #region webgpu-preview\r?\n[\s\S]*?^[ \t]*\/\/ #endregion webgpu-preview[^\n]*\n?/gm, '');
  if (file === 'package-lock.json') {
    // Workspace release versions do not change captured output; dependency versions still do.
    const lock = JSON.parse(bytes);
    delete lock.version;
    for (const [key, entry] of Object.entries(lock.packages ?? {}))
      if (!key.includes('node_modules')) delete entry.version;
    return JSON.stringify(lock);
  }
  if (backend === 'webgl' && webgpuOnlyMembers.has(file)) {
    const code = bytes.toString();
    const names = webgpuOnlyMembers.get(file);
    const removed = [];
    const visit = node => {
      if (ts.isClassElement(node) && node.name && names.has(node.name.getText(ast)))
        removed.push([node.getFullStart(), node.getEnd()]);
      else ts.forEachChild(node, visit);
    };
    const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    visit(ast);
    return removed.reduceRight((text, [start, end]) => text.slice(0, start) + text.slice(end), code);
  }
  if (file === 'scripts/config/browser.json') {
    const configuration = JSON.parse(bytes);
    if (backend === 'webgl') delete configuration.profiles.preview.webgpuLinuxCi;
    return JSON.stringify(configuration);
  }
  if (file === 'scripts/browser/launch.utils.mjs' || file === 'scripts/preview/capture.mjs') {
    let code = bytes.toString();
    if (backend === 'webgl')
      code = code.replace(
        /^[ \t]*\/\/ #region webgpu-preview\r?\n[\s\S]*?^[ \t]*\/\/ #endregion webgpu-preview[^\n]*\n?/gm,
        '',
      );
    const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const printed = ts.createPrinter({ removeComments: true }).printFile(ast);
    const formatted = ts.createSourceFile(file, printed, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const tokens = [];
    const visit = node => {
      const children = node.getChildren(formatted);
      if (children.length) children.forEach(visit);
      else if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push([node.kind, node.getText(formatted)]);
    };
    visit(formatted);
    const closing = [ts.SyntaxKind.CloseBraceToken, ts.SyntaxKind.CloseBracketToken, ts.SyntaxKind.CloseParenToken];
    return JSON.stringify(
      tokens.filter(
        ([kind], index) =>
          kind !== ts.SyntaxKind.CommaToken ||
          !closing.includes(tokens[index + 1]?.[0]) ||
          tokens[index - 1]?.[0] === ts.SyntaxKind.OmittedExpression,
      ),
    );
  }
  return bytes;
}
function localSource() {
  return {
    files: groups.flatMap(prefix => tree(path.join(root, prefix)).map(file => path.relative(root, file))),
    read: file => fs.readFileSync(path.join(root, file)),
  };
}
/** Backend-scoped fingerprints plus tool-independent source identities for a conservative legacy bridge. */
export function previewFingerprints(examples, tools = {}, source = localSource(), legacy = false) {
  const files = orderedFiles(source),
    inputs = new Map(),
    sources = new Map();
  for (const backend of new Set(examples.map(example => example.previewSettings?.backend ?? previewDefaults.backend))) {
    const selected = legacy ? files : files.filter(file => relevant(file, backend));
    const common = createHash('sha256').update(JSON.stringify(tools));
    const visual = createHash('sha256');
    if (!legacy) common.update(`preview-v2:${backend}`);
    for (const file of selected) {
      const original = source.read(file);
      const bytes = legacy ? original : fingerprintBytes(file, original, backend);
      common.update(file).update(bytes);
      visual.update(file).update(bytes);
    }
    const sharedHash = common.digest('hex'),
      visualHash = visual.digest('hex');
    for (const example of examples.filter(
      entry => (entry.previewSettings?.backend ?? previewDefaults.backend) === backend,
    )) {
      const code = source.read(`examples/${example.file}`).toString();
      inputs.set(example.id, checksum(sharedHash + code));
      sources.set(example.id, checksum(visualHash + code));
    }
  }
  return { inputs, sources };
}
export function previewInputs(examples, tools = {}) {
  return previewFingerprints(examples, tools).inputs;
}
export function readPreviewManifest() {
  const file = path.join(previewDirectory, 'manifest.json');
  return fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { generatedBy: 'npm run generate:previews --workspace @rzmps/docs', examples: {} };
}
/** Validate cache identity and both media hashes before skipping expensive capture/encoding. */
export function previewIsCurrent(entry, inputHash, files) {
  if (
    !entry ||
    entry.inputHash !== inputHash ||
    entry.backend !== entry.actualBackend ||
    !['mp4', 'webm'].includes(entry.format)
  )
    return false;
  const names = Object.keys(entry.files ?? {});
  if (!names.some(name => name.endsWith('.png')) || !names.some(name => name.endsWith('.' + entry.format)))
    return false;
  return names.every(
    name => path.basename(name) === name && files?.[name] && checksum(files[name]) === entry.files[name],
  );
}
export function validatePreviews(examples, directory = previewDirectory, tools = {}) {
  if (!fs.existsSync(path.join(directory, 'manifest.json')))
    throw new Error('Preview manifest is missing; run npm run generate:previews --workspace @rzmps/docs');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const inputs = previewInputs(examples, tools);
  for (const example of examples) {
    const entry = manifest.examples[example.id];
    const settings = { ...previewDefaults, ...example.previewSettings };
    if (
      !entry ||
      entry.backend !== settings.backend ||
      entry.format !== settings.format ||
      entry.width !== settings.width ||
      entry.height !== settings.height ||
      entry.fps !== settings.fps ||
      entry.frames !== (settings.frames ?? Math.round(settings.duration * settings.fps))
    ) {
      throw new Error(`${example.id}: media configuration does not match example metadata`);
    }
    if (entry.inputHash !== inputs.get(example.id) || entry.backend !== entry.actualBackend) {
      throw new Error(
        `${example.id}: missing/stale preview or incorrect backend; ` +
          'run npm run generate:previews --workspace @rzmps/docs',
      );
    }
    for (const [file, hash] of Object.entries(entry.files ?? {})) {
      if (
        path.basename(file) !== file ||
        !fs.existsSync(path.join(directory, file)) ||
        checksum(fs.readFileSync(path.join(directory, file))) !== hash
      )
        throw new Error(`${example.id}: missing or corrupt ${file}`);
    }
    if (!entry.files?.[example.id + '.png'] || !entry.files?.[example.id + '.' + entry.format]) {
      throw new Error(`${example.id}: poster and video are required`);
    }
  }
  for (const id of Object.keys(manifest.examples))
    if (!inputs.has(id)) throw new Error(`Stale preview for removed example ${id}`);
}
