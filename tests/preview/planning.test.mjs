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
