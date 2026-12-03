import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

test('Chrome system dependencies install with root privileges into the runner browser cache', () => {
  for (const filename of ['preview.yml']) {
    const file = path.resolve(import.meta.dirname, '../../.github/workflows', filename);
    const workflow = parse(fs.readFileSync(file, 'utf8'));
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
    const install = steps.find(step => step.run?.includes('--install-deps'));
    assert.ok(install, `${filename}: missing Chrome installation`);
    assert.match(install.run, /sudo env "PATH=\$PATH"/, filename);
    assert.match(install.run, /"PUPPETEER_CACHE_DIR=\$HOME\/\.cache\/puppeteer"/, filename);
    assert.match(install.run, /npx --no-install puppeteer browsers install chrome --install-deps/, filename);
  }
});

test('automatic documentation builds validate site sources without capturing media', () => {
  const file = path.resolve(import.meta.dirname, '../../.github/workflows/docs.yml');
  const workflow = parse(fs.readFileSync(file, 'utf8'));
  const commands = Object.values(workflow.jobs)
    .flatMap(job => job.steps)
    .map(step => step.run ?? '')
    .join('\n');
  assert.match(commands, /build:site -- --skip-build --check-generated/);
  assert.doesNotMatch(commands, /deploy:site|generate:previews|puppeteer browsers install/);
  assert.match(commands, /check:site/);
});
