import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

function runFixture(t, source) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rzmps-concise-reporter-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.join(directory, 'example.test.mjs');
  const log = path.join(directory, 'full.tap');
  const reporter = path.resolve(import.meta.dirname, '../reporters/conciseReporter.mjs');
  fs.writeFileSync(fixture, source);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`,
    '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${log}`, fixture],
  { encoding: 'utf8', env });
  return { result, full: fs.readFileSync(log, 'utf8') };
}

test('CI reporter bounds console failures and retains complete diagnostics in TAP', t => {
  const { result, full } = runFixture(t, `
import test from 'node:test';
test('successful check', () => console.log('VERBOSE_SHADER_LOG ' + 'a'.repeat(2000)));
test('intentional failure', () => {
  console.error('RangeError: GPU context lost');
  throw new Error('Useful failure context ' + 'b'.repeat(2000));
});
`);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAIL intentional failure/);
  assert.match(result.stdout, /Useful failure context/);
  assert.match(result.stdout, /GPU context lost/);
  assert.match(result.stdout, /1 passed, 1 failed/);
  assert.doesNotMatch(result.stdout, /VERBOSE_SHADER_LOG/);
  assert(result.stdout.length < 1500, result.stdout);
  assert.match(full, /VERBOSE_SHADER_LOG/);
  assert(full.includes('b'.repeat(1000)));
});

test('uncaught file-level errors retain a short useful cause in CI output', t => {
  const { result, full } = runFixture(t, 'throw new RangeError("GPU buffer allocation failed");');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAIL/);
  assert.match(result.stdout, /RangeError: GPU buffer allocation failed/);
  assert.match(result.stdout, /0 passed, 1 failed/);
  assert(result.stdout.length < 1500, result.stdout);
  assert.match(full, /GPU buffer allocation failed/);
});
