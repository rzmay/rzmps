import assert from 'node:assert/strict';
import test from 'node:test';
import { previewFingerprints } from '../../apps/docs/scripts/preview-manifest.mjs';
import { createPreviewPlanner } from '../../scripts/preview/createPreviewPlanner.mjs';

const examples = [
  { id: 'fire', file: 'presets/fire.js', previewSettings: { backend: 'webgl' } },
  { id: 'gas', file: 'presets/gas.js', previewSettings: { backend: 'webgpu' } },
];
const tools = { chrome: '154', ffmpeg: '6.1' };
function source(overrides = {}) {
  const files = {
    'packages/rzmps/src/core/ParticleSystem.ts': 'simulation',
    'packages/rzmps/src/simulation/gpu/pressure.ts': 'pressure',
    'scripts/preview/harness.js': 'browser capture',
    'scripts/preview/captureWatchdog.utils.mjs': 'timeouts',
    'examples/presets/fire.js': 'fire',
    'examples/presets/gas.js': 'gas',
    'scripts/config/browser.json': JSON.stringify({ profiles: { preview: {} } }),
    'package-lock.json': JSON.stringify({ packages: {} }),
    ...overrides,
  };
  return { files: Object.keys(files), read: file => Buffer.from(files[file] ?? file) };
}
const baseline = source();
const legacy = previewFingerprints(examples, tools, baseline, true).inputs;
const revision = () => baseline;
const remote = id => ({ inputHash: legacy.get(id) });

test('GPU code, diagnostics and new planning helpers do not invalidate WebGL fingerprints', () => {
  const changed = source({
    'packages/rzmps/src/simulation/gpu/pressure.ts': 'compact pressure',
    'scripts/preview/captureWatchdog.utils.mjs': 'progress-aware timeout',
    'scripts/preview/createPreviewPlanner.mjs': 'planner',
  });
  const old = previewFingerprints(examples, tools, baseline).inputs;
  const next = previewFingerprints(examples, tools, changed).inputs;
  assert.equal(next.get('fire'), old.get('fire'));
  assert.notEqual(next.get('gas'), old.get('gas'));
  const planner = createPreviewPlanner(examples, tools, { source: changed, readRevision: revision });
  assert.equal(planner.decide(examples[0], remote('fire')).action, 'skip');
  assert.match(planner.decide(examples[0], remote('fire')).reason, /compatible WebGL/);
  assert.equal(planner.decide(examples[1], remote('gas')).action, 'generate');
});

test('legacy compatibility cannot hide future simulation, preset, capture, browser or tool changes', () => {
  for (const file of [
    'packages/rzmps/src/core/ParticleSystem.ts',
    'examples/presets/fire.js',
    'scripts/preview/harness.js',
    'scripts/config/browser.json',
    'apps/docs/scripts/preview-settings.mjs',
  ]) {
    const planner = createPreviewPlanner(examples, tools, {
      source: source({
        [file]: file.endsWith('.json') ? JSON.stringify({ profiles: { preview: { args: ['changed'] } } }) : 'changed',
      }),
      readRevision: revision,
    });
    assert.equal(planner.decide(examples[0], remote('fire')).action, 'generate', file);
  }
  const planner = createPreviewPlanner(
    examples,
    { ...tools, chrome: '155' },
    { source: baseline, readRevision: revision },
  );
  assert.equal(planner.decide(examples[0], remote('fire')).action, 'generate');
});

test('current media skips; missing, unknown or forced WebGL media still regenerates normally', () => {
  const planner = createPreviewPlanner(examples, tools, { source: baseline, readRevision: revision });
  assert.equal(planner.decide(examples[0], { inputHash: planner.expected.get('fire') }).reason, 'current');
  assert.equal(planner.decide(examples[0], null).action, 'generate');
  assert.equal(planner.decide(examples[0], { inputHash: 'unknown' }).action, 'generate');
  assert.equal(planner.decide(examples[0], remote('fire'), true).action, 'generate');
});

test('GPU-only first-frame preparation and encoder tracing preserve existing WebGL input bytes', () => {
  for (const file of ['scripts/preview/harness.js', 'scripts/preview/startVideoStream.mjs']) {
    const before = source({ [file]: 'function capture() {\n  return 1;\n}\n' });
    const after = source({
      [file]:
        'function capture() {\n' +
        '  // #region webgpu-preview\n  prepareGPU();\n  // #endregion webgpu-preview\n' +
        '  return 1;\n}\n',
    });
    assert.equal(
      previewFingerprints(examples, tools, before).inputs.get('fire'),
      previewFingerprints(examples, tools, after).inputs.get('fire'),
    );
    assert.notEqual(
      previewFingerprints(examples, tools, before).inputs.get('gas'),
      previewFingerprints(examples, tools, after).inputs.get('gas'),
    );
  }
});

test('GPU browser configuration and marked arguments preserve WebGL identity only', () => {
  const file = 'scripts/browser/launch.utils.mjs';
  const original = source({ [file]: 'export function args({ value } = {}) { return [value]; }' });
  const changed = source({
    [file]: `export function args({ value,
      // #region webgpu-preview
      backend,
      // #endregion webgpu-preview
    } = {}) { return [value,
      // #region webgpu-preview
      backend === 'webgpu' ? 'extra' : '',
      // #endregion webgpu-preview
    ]; }`,
    'scripts/config/browser.json': JSON.stringify({ profiles: { preview: { webgpuLinuxCi: ['--no-turbofan'] } } }),
  });
  const before = previewFingerprints(examples, tools, original).inputs;
  const after = previewFingerprints(examples, tools, changed).inputs;
  assert.equal(before.get('fire'), after.get('fire'));
  assert.notEqual(before.get('gas'), after.get('gas'));
});

test('normalization preserves executable strings, regular expressions and automatic semicolon behavior', () => {
  const file = 'scripts/preview/capture.mjs';
  for (const [before, after] of [
    ['const value = "a b";', 'const value = "ab";'],
    ['const value = /a b/;', 'const value = /ab/;'],
    ['function value() { return\n1; }', 'function value() { return 1; }'],
    ['const value = [1, ,];', 'const value = [1];'],
  ]) {
    assert.notEqual(
      previewFingerprints(examples, tools, source({ [file]: before })).inputs.get('fire'),
      previewFingerprints(examples, tools, source({ [file]: after })).inputs.get('fire'),
      before,
    );
  }
});

test('workspace release versions and WebGPU-only renderer members do not invalidate WebGL fingerprints', () => {
  const lock = (workspace, dependency) =>
    JSON.stringify({
      version: workspace,
      packages: {
        '': { version: workspace },
        'packages/rzmps': { version: workspace },
        'node_modules/three': { version: dependency },
      },
    });
  const volume = (gpu, shared) =>
    `class VolumeRenderer {\n  private sampleVolume() { return '${gpu}'; }\n  update() { return '${shared}'; }\n}\n`;
  const fingerprints = (overrides = {}) =>
    previewFingerprints(
      examples,
      tools,
      source({
        'package-lock.json': lock('3.0.0', '0.186.0'),
        'packages/rzmps/src/rendering/renderers/VolumeRenderer.ts': volume('skip', 'glsl'),
        'packages/rzmps/src/modules/GasModule.ts': 'render callbacks',
        ...overrides,
      }),
    ).inputs;
  const old = fingerprints();
  const released = fingerprints({ 'package-lock.json': lock('3.0.1', '0.186.0') });
  assert.equal(released.get('fire'), old.get('fire'));
  assert.equal(released.get('gas'), old.get('gas'));
  assert.notEqual(fingerprints({ 'package-lock.json': lock('3.0.0', '0.187.0') }).get('fire'), old.get('fire'));
  const gpuOnly = fingerprints({
    'packages/rzmps/src/rendering/renderers/VolumeRenderer.ts': volume('skip empty gas', 'glsl'),
    'packages/rzmps/src/modules/GasModule.ts': 'render callbacks for existing gas',
  });
  assert.equal(gpuOnly.get('fire'), old.get('fire'));
  assert.notEqual(gpuOnly.get('gas'), old.get('gas'));
  const shared = fingerprints({
    'packages/rzmps/src/rendering/renderers/VolumeRenderer.ts': volume('skip', 'changed glsl'),
  });
  assert.notEqual(shared.get('fire'), old.get('fire'));
});

test('Mac and Actions accept each other’s publications of unchanged sources despite different encoders', () => {
  const macTools = { chrome: '154', ffmpeg: '8.1' };
  const published = 'a'.repeat(40),
    older = 'b'.repeat(40);
  const revisions = { [published]: baseline, [older]: source({ 'packages/rzmps/src/core/ParticleSystem.ts': 'old' }) };
  const readRevision = commit => {
    if (!revisions[commit]) throw new Error('missing revision');
    return revisions[commit];
  };
  const publication = (id, hostTools, commit, local) => ({
    inputHash: previewFingerprints(examples, hostTools, revisions[commit]).inputs.get(id),
    generation: { commit, runId: 1, runAttempt: 1, ...(local ? { local: true } : {}) },
  });
  const actions = createPreviewPlanner(examples, tools, { source: baseline, readRevision });
  const mac = createPreviewPlanner(examples, macTools, { source: baseline, readRevision, local: true });

  // Actions keeps a current Mac publication but replaces a stale one.
  assert.equal(actions.decide(examples[1], publication('gas', macTools, published, true)).action, 'skip');
  assert.equal(actions.decide(examples[1], publication('gas', macTools, older, true)).action, 'generate');
  // Actions still regenerates its own publications when its toolchain changes.
  assert.equal(
    actions.decide(examples[1], publication('gas', { ...tools, ffmpeg: '7' }, published)).action,
    'generate',
  );

  // The Mac skips current Actions publications, including WebGL, and covers stale, missing or unreadable ones.
  assert.equal(mac.decide(examples[0], publication('fire', tools, published)).action, 'skip');
  assert.equal(mac.decide(examples[1], publication('gas', tools, published)).action, 'skip');
  assert.equal(mac.decide(examples[1], publication('gas', tools, older)).action, 'generate');
  assert.equal(mac.decide(examples[1], null).action, 'generate');
  const unreadable = { ...publication('gas', tools, published), generation: { commit: 'c'.repeat(40) } };
  assert.equal(mac.decide(examples[1], unreadable).action, 'generate');
});
