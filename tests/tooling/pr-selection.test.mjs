import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const root = path.resolve(import.meta.dirname, '../..');
const workflow = parse(fs.readFileSync(path.join(root, '.github/workflows/benchmark.yml'), 'utf8'));

function selection(...files) {
  const input = files.map(file => file + '\0').join('');
  return execFileSync(process.execPath, ['tests/selectPRTestSet.mjs'], { cwd: root, input, encoding: 'utf8' }).trim();
}

test('site-only PRs skip benchmarks and package tests', () => {
  const files = ['README.md', 'apps/docs/src/page.md', 'apps/demo/src/pages/index.jsx', 'examples/presets/snow.js'];
  for (const file of files) {
    assert.equal(workflow.on.pull_request.paths.some(pattern => path.matchesGlob(file, pattern)), false, file);
  }
  assert.equal(selection(...files), 'TEST_SET=non-package');
});

test('Markdown under benchmark and package directories stays on the reduced suite', () => {
  const patterns = workflow.on.pull_request.paths;
  for (const file of ['benchmarks/README.md', 'packages/rzmps/README.md', 'apps/demo/benchmarks/README.md']) {
    const lastMatch = patterns.findLast(pattern => path.matchesGlob(file, pattern.replace(/^!/, '')));
    assert.ok(lastMatch?.startsWith('!'), file);
    assert.equal(selection(file), 'TEST_SET=non-package', file);
  }
});

test('package and benchmark paths retain benchmarks and default tests on mixed PRs', () => {
  for (const file of [
    'packages/rzmps/src/core/ParticleSystem.ts',
    'packages/ammo/package.json',
    'benchmarks/config/sets.json',
    'apps/demo/benchmarks/fluids/sample.benchmark.js',
    'apps/demo/src/pages/BenchmarkPage.jsx',
  ]) {
    assert.ok(workflow.on.pull_request.paths.some(pattern => path.matchesGlob(file, pattern)), file);
    assert.equal(selection('benchmarks/README.md', file), 'TEST_SET=default', file);
  }
  assert.equal(selection('package-lock.json'), 'TEST_SET=default');
  assert.equal(selection(), 'TEST_SET=default');
});

test('author maintenance only considers preset and scene factories', () => {
  const maintenance = parse(fs.readFileSync(path.join(root, '.github/workflows/pr-maintenance.yml'), 'utf8'));
  const trigger = maintenance.on.pull_request;
  assert.deepEqual(trigger.types, ['opened', 'reopened', 'synchronize']);
  const matches = file => trigger.paths.findLast(pattern => path.matchesGlob(file, pattern.replace(/^!/, '')));
  for (const file of ['examples/presets/snow.js', 'examples/scenes/wind.js']) {
    assert.ok(matches(file) && !matches(file).startsWith('!'), file);
  }
  for (const file of ['examples/presets/index.js', 'examples/scenes/index.js', 'examples/utils/helper.js',
    'examples/README.md', 'apps/demo/src/pages/index.jsx', 'packages/rzmps/package.json']) {
    assert.ok(!matches(file) || matches(file).startsWith('!'), file);
  }
  const steps = maintenance.jobs['generated-updates'].steps;
  const check = steps.findIndex(step => step.id === 'examples');
  assert.ok(check > 0 && check < steps.findIndex(step => step.run?.includes('npm ci')));
  for (const step of steps.slice(check + 1)) assert.equal(step.if, "steps.examples.outputs.added == 'true'");
});
