import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const root = new URL('../../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');

test('Render deploys site sources without Chromium, generation, restoration or required media', () => {
  const service = parse(read('render.yaml')).services[0];
  assert.equal(service.staticPublishPath, 'dist');
  assert.equal(service.envVars.find(entry => entry.key === 'PREVIEW_MEDIA_BASE_URL').sync, false);
  assert.doesNotMatch(service.buildCommand, /puppeteer|chrome|ffmpeg|generate:previews/);
  assert.doesNotMatch(read('scripts/processes.mjs'), /restore:previews|generate:previews|validate-assets/);
  assert.match(read('scripts/processes.mjs'), /checkDocs/);
});

test('trusted release changes plan dynamic independent captures with shared builds and bounded parallelism', () => {
  const workflow = parse(read('.github/workflows/preview.yml'));
  assert.deepEqual(workflow.on.push.branches, ['release']);
  assert.ok(workflow.on.workflow_dispatch.inputs.presets);
  assert.equal(workflow.on.workflow_dispatch.inputs.force.type, 'boolean');
  assert.ok(workflow.on.schedule.length);
  assert.equal(workflow.on.pull_request, undefined);
  assert.match(workflow.jobs.plan.if, /refs\/heads\/release/);
  const capture = workflow.jobs.capture;
  assert.equal(capture.strategy['fail-fast'], false);
  assert.match(String(capture.strategy['max-parallel']), /10/);
  assert.match(capture.strategy.matrix, /needs\.plan\.outputs\.matrix/);
  // WebGPU captures run on SwiftShader and need most of the hosted runner's 360-minute job limit.
  assert.equal(capture['timeout-minutes'], "${{ matrix.backend == 'webgpu' && 345 || 45 }}");
  assert.match(capture.concurrency.group, /matrix\.id/);
  assert.equal(capture.concurrency['cancel-in-progress'], true);
  const commands = capture.steps.map(step => step.run ?? '').join('\n');
  assert.doesNotMatch(commands, /npm run build/);
  assert.match(commands, /tar -xzf/);
  assert.match(commands, /publish\.mjs capture/);
  assert.match(commands, /publish\.mjs validate/);
  assert.match(commands, /publish\.mjs publish/);
  assert.equal(capture.env.RZMPS_PREVIEW_TIMEOUT_MS, "${{ matrix.backend == 'webgpu' && '18000000' || '1800000' }}");
  assert.equal(capture.env.RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS, '60000');
  const credentialSteps = capture.steps.filter(step => step.env?.R2_SECRET_ACCESS_KEY);
  assert.equal(credentialSteps.length, 1);
  assert.match(credentialSteps[0].run, /publish\.mjs publish/);
  assert.equal(capture.env.R2_SECRET_ACCESS_KEY, undefined);
  assert.ok(workflow.jobs.maintenance);
  assert.ok(workflow.jobs.prepare.steps.some(step => step.run?.includes('check-store')));
  for (const job of Object.values(workflow.jobs))
    assert.equal(
      job.steps.some(step => /npm@latest/.test(step.run ?? '')),
      false,
    );
});
