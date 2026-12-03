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
