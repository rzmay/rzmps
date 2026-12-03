import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readBenchmarkContract, runRevisionBenchmark } from '../../benchmarks/lib/runRevisionBenchmark.mjs';

const root = path.resolve(import.meta.dirname, '../..');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rzmps benchmark contract '));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manifest = {
    private: true,
    scripts: Object.fromEntries(['prepare', 'build', 'run'].map(phase =>
      [`benchmark:${phase}`, `node relocated/entry.mjs ${phase}`])),
    rzmpsBenchmarks: { version: 1, site: 'generated/site', results: 'generated/results.json' },
  };
  const write = () => fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest));
  write();
  return { directory, manifest, write };
}

test('revision-owned commands survive moved entry points and preserve output overrides', t => {
  const { directory } = fixture(t);
  fs.mkdirSync(path.join(directory, 'relocated'));
  fs.writeFileSync(path.join(directory, 'relocated/entry.mjs'), `
import fs from 'node:fs';
import path from 'node:path';
const [phase, ...args] = process.argv.slice(2);
const flag = phase === 'build' ? '--out-dir' : '--output';
const output = args.includes(flag) ? args[args.indexOf(flag) + 1] : phase + '.json';
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({ phase, args, cwd: process.cwd() }));
`);
  const execute = (command, args, options) => execFileSync(command, args, { ...options, stdio: 'pipe' });
  runRevisionBenchmark(directory, 'prepare', [], execute);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'prepare.json'))).phase, 'prepare');

  const site = path.join(directory, 'custom site.json');
  execFileSync(process.execPath, [path.join(root, 'benchmarks/build.mjs'),
    '--library-root', directory, '--out-dir', site], { stdio: 'pipe' });
  assert.equal(JSON.parse(fs.readFileSync(site)).phase, 'build', 'the branch does not need apps/demo/benchmark.html');

  const output = path.join(directory, 'custom results.json');
  const args = ['--output', output, '--dist', site, '--selection', 'pr', '--simulation-clock', 'fixed', '--vsync'];
  runRevisionBenchmark(directory, 'run', args, execute);
  const result = JSON.parse(fs.readFileSync(output));
  assert.deepEqual(result.args, args);
  assert.equal(result.cwd, fs.realpathSync(directory));
  assert.equal(readBenchmarkContract(directory).results, 'generated/results.json');
});

test('legacy revisions fail with contract guidance instead of guessed paths', t => {
  const { directory, manifest, write } = fixture(t);
  delete manifest.rzmpsBenchmarks;
  write();
  assert.throws(() => readBenchmarkContract(directory), /Backport the version-1 root manifest contract/);
  manifest.rzmpsBenchmarks = { version: 2 };
  write();
  assert.throws(() => readBenchmarkContract(directory), /unsupported/);
  manifest.rzmpsBenchmarks = { version: 1, site: 'site', results: 'results.json' };
  delete manifest.scripts['benchmark:build'];
  write();
  assert.throws(() => readBenchmarkContract(directory), /missing benchmark:build/);
});
