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

test('package and benchmark paths retain benchmarks and default tests on mixed PRs', () => {
  for (const file of [
    'packages/rzmps/src/core/ParticleSystem.ts',
    'packages/ammo/package.json',
    'benchmarks/config/sets.json',
    'apps/demo/benchmarks/fluids/sample.benchmark.js',
    'apps/demo/src/pages/BenchmarkPage.jsx',
  ]) {
    assert.ok(workflow.on.pull_request.paths.some(pattern => path.matchesGlob(file, pattern)), file);
    assert.equal(selection('README.md', file), 'TEST_SET=default', file);
  }
  assert.equal(selection('package-lock.json'), 'TEST_SET=default');
  assert.equal(selection(), 'TEST_SET=default');
});
