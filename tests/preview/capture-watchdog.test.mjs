import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCaptureWatchdog } from '../../scripts/preview/captureWatchdog.utils.mjs';
import { preparePreviewBuild } from '../../scripts/preview/build.mjs';
import { parseOptions } from '../../scripts/preview/capture.mjs';

function setEnvironment(t, name, value) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

const defaults = { frames: 10, progressTimeoutMs: 60000, timeoutMs: 1800000 };

test('first-frame pending awaits survive unrelated shader completions and only unique completions advance', () => {
  let time = 0;
  const watchdog = createCaptureWatchdog(defaults, { now: () => time });
  assert.equal(watchdog.report({ phase: 'operation-start', operationId: 1, operation: 'pngReadback' }), false);
  assert.equal(watchdog.report({ phase: 'operation-start', operationId: 2, operation: 'GPUBuffer.mapAsync' }), false);
  watchdog.report({ phase: 'shader-ready', shader: 200 });
  assert.deepEqual(watchdog.snapshot().pendingOperations, ['pngReadback', 'GPUBuffer.mapAsync']);
  time = 20;
  assert.equal(watchdog.report({ phase: 'operation-ready', operationId: 2 }), true);
  time = 40;
  assert.equal(watchdog.report({ phase: 'operation-ready', operationId: 2 }), false);
  assert.equal(watchdog.snapshot().idleMs, 20);
  assert.deepEqual(watchdog.snapshot().pendingOperations, ['pngReadback']);
  assert.equal(watchdog.report({ phase: 'operation-failed', operationId: 1 }), false);
  assert.deepEqual(watchdog.snapshot().pendingOperations, []);
});

test('timeout defaults, compatibility, environment and CLI precedence', t => {
  for (const name of ['RZMPS_PREVIEW_TIMEOUT_MS', 'RZMPS_PREVIEW_INIT_TIMEOUT_MS', 'RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS'])
    setEnvironment(t, name, undefined);
  const options = parseOptions([]);
  assert.equal(options.timeoutMs, 1800000);
  assert.equal(options.initTimeoutMs, 120000);
  assert.equal(options.progressTimeoutMs, 60000);
  process.env.RZMPS_PREVIEW_TIMEOUT_MS = '900000';
  process.env.RZMPS_PREVIEW_INIT_TIMEOUT_MS = '90000';
  process.env.RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS = '45000';
  assert.equal(parseOptions([]).timeoutMs, 900000);
  assert.equal(parseOptions([]).initTimeoutMs, 90000);
  assert.equal(parseOptions([]).progressTimeoutMs, 45000);
  assert.equal(parseOptions(['--timeout-ms', '600000']).timeoutMs, 600000);
  assert.equal(parseOptions(['--init-timeout-ms', '5000']).initTimeoutMs, 5000);
  assert.equal(parseOptions(['--progress-timeout-ms', '1000']).progressTimeoutMs, 1000);
  for (const flag of ['--timeout-ms', '--init-timeout-ms', '--progress-timeout-ms'])
    for (const invalid of ['0', '-1', 'NaN', 'Infinity', '1.5', '2147483648'])
      assert.throws(() => parseOptions([`${flag}=${invalid}`]), /timer-safe/);
});

test('only advancing completed work refreshes idle time', () => {
  let time = 0;
  const watchdog = createCaptureWatchdog(defaults, { now: () => time });
  time = 10;
  for (const phase of [
    'capture-start',
    'shader-module',
    'shader-compile',
    'light-update',
    'light-updated',
    'gpu-submit',
    'warmup-submit',
    'frame-render',
    'frame-export',
  ])
    assert.equal(watchdog.report({ phase, step: 9999, frame: 9 }), false);
  assert.equal(watchdog.snapshot().idleMs, 10);
  assert.equal(watchdog.report({ phase: 'renderer-ready' }), true);
  time = 20;
  assert.equal(watchdog.report({ phase: 'renderer-ready' }), false);
  assert.equal(watchdog.report({ phase: 'warmup-progress', step: 30 }), true);
  time = 30;
  assert.equal(watchdog.report({ phase: 'warmup-progress', step: 30 }), false);
  assert.equal(watchdog.report({ phase: 'warmup-progress', step: 29 }), false);
  assert.equal(watchdog.snapshot().idleMs, 10);
  assert.equal(watchdog.report({ phase: 'frame-complete', frame: 0 }), true);
  time = 40;
  assert.equal(watchdog.report({ phase: 'frame-complete', frame: 0 }), false);
  assert.equal(watchdog.report({ phase: 'frame-complete', frame: -1 }), false);
  assert.equal(watchdog.report({ phase: 'assets-ready' }), false);
  assert.equal(watchdog.snapshot().idleMs, 10);
  assert.equal(watchdog.report({ phase: 'frame-complete', frame: 1 }), true);
  assert.equal(watchdog.snapshot().completedFrames, 2);
  assert.ok(watchdog.snapshot().rollingFPS > 0);
  assert.ok(watchdog.snapshot().etaMs > 0);
  assert.equal(watchdog.report({ phase: 'encoding-start' }), false);
  assert.equal(watchdog.snapshot().stage, 'encoding');
  assert.equal(watchdog.report({ phase: 'encoding-complete' }), false);
  assert.equal(watchdog.snapshot().stage, 'complete');
});

function fixture(t, options = defaults) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let time = 0;
  const heartbeats = [];
  const watchdog = createCaptureWatchdog(options, { now: () => time, heartbeat: state => heartbeats.push(state) });
  return {
    watchdog,
    heartbeats,
    async advance(ms) {
      time += ms;
      t.mock.timers.tick(ms);
      await setImmediate();
    },
  };
}

test('healthy captures can exceed 180 seconds and stop heartbeat on completion', async t => {
  const { watchdog, heartbeats, advance } = fixture(t);
  let finish;
  const run = watchdog.run(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await advance(0);
  for (let frame = 0; frame < 6; frame++) {
    await advance(40000);
    watchdog.report({ phase: 'frame-complete', frame });
  }
  assert.equal(watchdog.snapshot().elapsedMs, 240000);
  assert.ok(heartbeats.some(state => state.completedFrames > 0 && state.etaMs > 0));
  finish('done');
  assert.equal(await run, 'done');
  const count = heartbeats.length;
  await advance(1800000);
  assert.equal(heartbeats.length, count);
});

test('diagnostic noise and duplicate frames cannot keep a stalled capture alive', async t => {
  const { watchdog, advance } = fixture(t);
  watchdog.report({ phase: 'frame-complete', frame: 0 });
  const run = watchdog.run(() => new Promise(() => {}));
  const failed = assert.rejects(run, /no meaningful progress.*60000ms/);
  await advance(30000);
  watchdog.report({ phase: 'light-updated', step: 100 });
  watchdog.report({ phase: 'frame-complete', frame: 0 });
  await advance(30000);
  await failed;
});

test('absolute deadline still terminates a progressing capture whose projection fitted', async t => {
  const { watchdog, advance } = fixture(t, { ...defaults, frames: 4, timeoutMs: 100000 });
  const failed = assert.rejects(
    watchdog.run(() => new Promise(() => {})),
    /Absolute preview capture timed out/,
  );
  for (const [frame, delay] of [10000, 10000, 30000].entries()) {
    await advance(delay);
    watchdog.report({ phase: 'frame-complete', frame });
  }
  assert.ok(watchdog.snapshot().projectedMs <= 100000);
  await advance(50000);
  await failed;
});

test('a progressing capture projected beyond its budget ends early as insufficient budget', async t => {
  const { watchdog, advance } = fixture(t, { ...defaults, frames: 100, timeoutMs: 3600000 });
  const failed = assert.rejects(
    watchdog.run(() => new Promise(() => {})),
    /budget insufficient.*not a stall/,
  );
  // 19 frames is below the 20% evidence threshold, so even a pessimistic projection keeps running.
  for (let frame = 0; frame < 19; frame++) {
    await advance(50000);
    watchdog.report({ phase: 'frame-complete', frame });
  }
  assert.ok(watchdog.snapshot().projectedMs > 3600000);
  await advance(10000);
  watchdog.report({ phase: 'frame-complete', frame: 19 });
  await advance(10000);
  await failed;
});

test('prebuilt site is validated and returned without building', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-prebuilt-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await assert.rejects(preparePreviewBuild({ site: directory }), /must contain preview.html/);
  await fs.mkdir(path.join(directory, 'preview.html'));
  await assert.rejects(preparePreviewBuild({ site: directory }), /must contain preview.html/);
  await fs.rm(path.join(directory, 'preview.html'), { recursive: true });
  await fs.writeFile(path.join(directory, 'preview.html'), 'fixture');
  setEnvironment(t, 'RZMPS_PREVIEW_SITE', directory);
  assert.equal(await preparePreviewBuild(), directory);
  assert.equal(await fs.readFile(path.join(directory, 'preview.html'), 'utf8'), 'fixture');
});

test('cold GPU preparation uses a bounded initialization budget rather than the frame idle budget', async t => {
  const { watchdog, advance } = fixture(t, { ...defaults, initTimeoutMs: 120000 });
  let finish;
  const run = watchdog.run(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await advance(0);
  watchdog.report({ phase: 'gpu-preparation' });
  await advance(70000);
  watchdog.report({ phase: 'gpu-prepared' });
  watchdog.report({ phase: 'warmup-progress', step: 1 });
  await advance(10000);
  finish('ready');
  assert.equal(await run, 'ready');
});

test('shader logging cannot extend the cold GPU initialization deadline', async t => {
  const { watchdog, advance } = fixture(t, { ...defaults, initTimeoutMs: 120000 });
  const failure = assert.rejects(
    watchdog.run(() => new Promise(() => {})),
    /GPU preparation timed out/,
  );
  watchdog.report({ phase: 'gpu-preparation' });
  await advance(60000);
  watchdog.report({ phase: 'shader-module' });
  watchdog.report({ phase: 'gpu-preparation' });
  await advance(60000);
  await failure;
});

test('completed pipelines renew preparation inactivity beyond 120 seconds; duplicate completions do not', async t => {
  const { watchdog, advance } = fixture(t, { ...defaults, initTimeoutMs: 120000 });
  let finish;
  const run = watchdog.run(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await advance(0);
  watchdog.report({ phase: 'gpu-preparation' });
  for (let pipelineId = 1; pipelineId <= 4; pipelineId++) {
    await advance(100000);
    assert.equal(watchdog.report({ phase: 'pipeline-ready', pipelineId }), true);
    await advance(1);
    assert.equal(watchdog.report({ phase: 'pipeline-ready', pipelineId }), false);
    assert.equal(watchdog.snapshot().idleMs, 1);
  }
  finish('ready');
  assert.equal(await run, 'ready');
});

test('only unique completed shaders and advancing queue completions count as GPU progress', () => {
  const watchdog = createCaptureWatchdog(defaults);
  assert.equal(watchdog.report({ phase: 'shader-module', shader: 1 }), false);
  assert.equal(watchdog.report({ phase: 'shader-ready', shader: 1 }), true);
  assert.equal(watchdog.report({ phase: 'shader-ready', shader: 1 }), false);
  assert.equal(watchdog.report({ phase: 'queue-submit', submissions: 10 }), false);
  assert.equal(watchdog.report({ phase: 'queue-complete', submissions: 10 }), true);
  assert.equal(watchdog.report({ phase: 'queue-checkpoint', submissions: 9 }), false);
});
