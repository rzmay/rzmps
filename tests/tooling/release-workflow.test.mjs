import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

test('publishing uses runner-local version synchronization without writing to the protected release branch', () => {
  const workflow = parse(fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['release']);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(workflow.permissions['id-token'], 'write');

  const steps = workflow.jobs.publish.steps;
  const syncIndex = steps.findIndex(step => step.name === 'Sync demo package versions for this build');
  const installIndex = steps.findIndex(step => step.run === 'npm ci');
  assert.ok(syncIndex >= 0 && syncIndex < installIndex);
  assert.match(steps[syncIndex].run, /npm install --package-lock-only --ignore-scripts/);
  assert.doesNotMatch(steps.map(step => step.run ?? '').join('\n'), /git\s+(?:add|commit|push)\b/);
  assert.ok(steps.some(step => step.run?.includes('npm stage publish --access public')));
});


test('release installs the declared npm version rather than an unbounded latest major', () => {
  const workflow = parse(fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.match(manifest.packageManager, /^npm@\d+\.\d+\.\d+$/);
  const steps = workflow.jobs.publish.steps;
  const npmIndex = steps.findIndex(step => step.name === 'Use project npm version');
  assert.ok(npmIndex >= 0 && npmIndex < steps.findIndex(step => step.run === 'npm ci'));
  assert.equal(steps[npmIndex].run,
    'npm install --global "$(node --print \'require("./package.json").packageManager\')"');
  assert.doesNotMatch(steps.map(step => step.run ?? '').join('\n'), /npm@latest/);
});
