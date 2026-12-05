import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { browserArguments } from '../../scripts/browser/launch.utils.mjs';
import { packRGBA } from '../../scripts/preview/readback.utils.mjs';
import { installWebGPUDiagnostics } from '../../scripts/preview/webgpuDiagnostics.mjs';
import { attachBrowserDiagnostics } from '../../scripts/preview/browserDiagnostics.mjs';

test('optimizing-JIT workaround is scoped to software WebGPU previews', () => {
  const options = { platform: 'linux', ci: true, backend: 'webgpu' };
  const flag = '--js-flags=--no-maglev --no-turbofan';
  assert.ok(browserArguments(options).includes(flag));
  for (const overrides of [{ backend: 'webgl' }, { software: false }, { profile: 'test' }, { profile: 'benchmark' }])
    assert.ok(!browserArguments({ ...options, ...overrides }).includes(flag));
});

test('software flags are limited to Linux CI; native previews keep their graphics backend', () => {
  const linux = browserArguments({ platform: 'linux', ci: true });
  assert.ok(linux.includes('--use-webgpu-adapter=swiftshader'));
  assert.ok(linux.includes('--disable-gpu-watchdog'));
  assert.ok(linux.includes('--js-flags=--no-maglev'));
  assert.ok(!linux.includes('--disable-gpu'));
  for (const platform of ['darwin', 'win32']) {
    const native = browserArguments({ platform, ci: true });
    assert.ok(!native.includes('--use-webgpu-adapter=swiftshader'));
    assert.ok(!native.includes('--disable-gpu-watchdog'));
    assert.ok(!native.includes('--js-flags=--no-maglev'));
  }
});

test('Render uses Linux software rendering even when CI is not set', () => {
  const previousCI = process.env.CI;
  const previousRender = process.env.RENDER;
  try {
    delete process.env.CI;
    process.env.RENDER = 'true';
    const flags = browserArguments({ platform: 'linux' });
    assert.ok(flags.includes('--use-angle=swiftshader'));
    assert.ok(flags.includes('--enable-unsafe-swiftshader'));
    assert.ok(flags.includes('--use-webgpu-adapter=swiftshader'));
    assert.ok(!flags.includes('--use-angle=default'));
    assert.ok(browserArguments({ platform: 'linux', ci: false }).includes('--use-angle=default'));
    delete process.env.RENDER;
    assert.ok(browserArguments({ platform: 'linux' }).includes('--use-angle=default'));
  } finally {
    if (previousCI === undefined) delete process.env.CI;
    else process.env.CI = previousCI;
    if (previousRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = previousRender;
  }
});

test('RGBA readback removes padded rows and rejects incomplete output', () => {
  const padded = new Uint8Array(264);
  padded.set([1, 2, 3, 4, 5, 6, 7, 8]);
  padded.set([9, 10, 11, 12, 13, 14, 15, 16], 256);
  assert.deepEqual(
    [...packRGBA(padded, 2, 2)],
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
  assert.deepEqual([...packRGBA(new Uint8Array([1, 2, 3, 4]), 1, 1)], [1, 2, 3, 4]);
  assert.throws(() => packRGBA(new Uint8Array(12), 2, 2), /Incomplete/);
  const destination = new Uint8ClampedArray(16);
  assert.equal(packRGBA(padded, 2, 2, destination), destination);
  assert.deepEqual(
    [...destination],
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
  assert.throws(() => packRGBA(padded, 2, 2, new Uint8ClampedArray(8)), /destination size/);
});

test('WebGPU instrumentation records failures and pipeline timing without replacing results', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const events = [];
  const callbacks = new Map();
  let lost;
  const pipeline = {};
  const device = {
    features: new Set(['core-features-and-limits']),
    limits: Object.create({ maxBindGroups: 4 }),
    lost: new Promise(resolve => {
      lost = resolve;
    }),
    addEventListener: (name, callback) => callbacks.set(name, callback),
    createShaderModule: () => ({
      getCompilationInfo: async () => ({ messages: [{ type: 'error', message: 'bad shader', lineNum: 3 }] }),
    }),
    queue: { submit: () => 'submitted', onSubmittedWorkDone: async () => {} },
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: () => 'bound',
        dispatchWorkgroups: () => 42,
        dispatchWorkgroupsIndirect: () => 43,
      }),
    }),
    createRenderPipeline: () => pipeline,
    createComputePipeline: () => pipeline,
    createRenderPipelineAsync: async () => pipeline,
    createComputePipelineAsync: async () => pipeline,
  };
  const adapter = {
    features: new Set(),
    limits: Object.create({ maxBindGroups: 4 }),
    info: { vendor: 'test' },
    requestDevice: async () => device,
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { gpu: { requestAdapter: async () => adapter } },
  });
  globalThis.rzmpsPreviewReport = event => events.push(event);
  try {
    installWebGPUDiagnostics();
    const selected = await navigator.gpu.requestAdapter({ featureLevel: 'compatibility' });
    const result = await selected.requestDevice({});
    assert.equal(result, device);
    const pass = result.createCommandEncoder().beginComputePass();
    assert.equal(pass.setPipeline({ label: 'kernel' }), 'bound');
    assert.equal(pass.dispatchWorkgroups(2, 3, 1), 42);
    assert.equal(result.queue.submit([]), 'submitted');
    const completion = result.queue.onSubmittedWorkDone();
    result.queue.submit([]);
    await completion;
    assert.deepEqual(events.find(event => event.phase === 'compute-dispatch').dimensions, [2, 3, 1]);
    assert.ok(events.some(event => event.phase === 'queue-complete' && event.dispatches === 1));
    assert.equal(
      events.find(event => event.phase === 'queue-complete').submissions,
      1,
      'a fence cannot complete work submitted after that fence was requested',
    );
    result.createShaderModule({ label: 'example', code: 'invalid' });
    assert.equal(result.createRenderPipeline({ label: 'render' }), pipeline);
    const descriptor = { label: 'compute' };
    const pending = result.createComputePipelineAsync(descriptor);
    descriptor.label = 'reset by renderer';
    assert.equal(await pending, pipeline);
    assert.ok(events.some(event => event.phase === 'pipeline-ready' && event.label === 'compute'));
    assert.equal(
      events.find(event => event.phase === 'pipeline-ready' && event.label === 'render').completion,
      'api-return',
    );
    assert.equal(
      events.find(event => event.phase === 'pipeline-ready' && event.label === 'compute').completion,
      'compiled',
    );
    let finishMap;
    const operation = globalThis.rzmpsPreviewOperation(
      'readback fixture',
      () =>
        new Promise(resolve => {
          finishMap = resolve;
        }),
    );
    const waiting = events.find(event => event.phase === 'operation-start' && event.operation === 'readback fixture');
    assert.ok(waiting);
    assert.ok(!events.some(event => event.phase === 'operation-ready' && event.operationId === waiting.operationId));
    finishMap(42);
    assert.equal(await operation, 42);
    assert.ok(events.some(event => event.phase === 'operation-ready' && event.operationId === waiting.operationId));
    callbacks.get('uncapturederror')({ error: { name: 'GPUValidationError', message: 'invalid buffer' } });
    lost({ reason: 'unknown', message: 'Instance dropped' });
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const phase of [
      'adapter-ready',
      'device-ready',
      'shader-module',
      'shader-error',
      'pipeline-ready',
      'gpu-error',
      'device-lost',
    ]) {
      assert.ok(
        events.some(event => event.phase === phase),
        phase,
      );
    }
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    delete globalThis.rzmpsPreviewReport;
    delete globalThis.rzmpsPreviewOperation;
  }
});

test('progress and stderr survive failure and optional GPU diagnostics can fail safely', async () => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-preview-diagnostics-'));
  const bindings = new Map();
  let stderr;
  const messages = [];
  const log = console.log;
  console.log = message => messages.push(message);
  const browser = {
    version: async () => 'Chrome/test',
    on: () => {},
    process: () => ({
      stderr: {
        on: (_name, callback) => {
          stderr = callback;
        },
      },
    }),
    target: () => ({
      createCDPSession: async () => {
        throw new Error('GPU process unavailable');
      },
    }),
  };
  const page = {
    exposeFunction: async (name, callback) => bindings.set(name, callback),
    evaluateOnNewDocument: async () => {},
    on: () => {},
  };
  try {
    const diagnostics = await attachBrowserDiagnostics(
      browser,
      page,
      { example: 'fixture', backend: 'webgpu', output },
      [],
      event => event.phase === 'frame-complete',
    );
    await diagnostics.snapshot();
    await bindings.get('rzmpsPreviewReport')({ phase: 'adapter-ready', info: { vendor: 'verified' } });
    await bindings.get('rzmpsPreviewReport')({ phase: 'warmup-submit', step: 30 });
    await bindings.get('rzmpsPreviewReport')({ phase: 'simulation-updated', nextStep: 31 });
    await bindings.get('rzmpsPreviewReport')({ phase: 'pipeline-ready', pipelineId: 1, durationMs: 125 });
    await bindings.get('rzmpsPreviewReport')({ phase: 'gpu-error', message: 'validation fixture' });
    for (let frame = 0; frame < 100; frame++)
      await bindings.get('rzmpsPreviewReport')({ phase: 'frame-complete', step: 31 + frame, frame });
    for (let index = 0; index < 350; index++) diagnostics.report({ phase: 'graph-stage', name: 'shader' });
    stderr(Buffer.from('GPU process crashed'));
    await diagnostics.save();
    const saved = JSON.parse(await fs.readFile(path.join(output, 'diagnostics.json'), 'utf8'));
    assert.equal(saved.gpu['adapter-ready'].info.vendor, 'verified');
    assert.equal(saved.progress.step, 130);
    assert.equal(saved.progress.frame, 99);
    assert.equal(saved.lastCompleted['simulation-updated'].nextStep, 31);
    assert.equal(saved.lastCompleted['frame-complete'].frame, 99);
    assert.equal(saved.gpu.pipelineTimings[0].durationMs, 125);
    assert.equal(saved.failures[0].message, 'validation fixture');
    assert(messages.length <= 3, 'per-frame diagnostics must remain in the artifact, not the console');
    assert.match(saved.systemInfoError, /unavailable/);
    assert.match(await fs.readFile(path.join(output, 'chromium.log'), 'utf8'), /GPU process crashed/);
  } finally {
    console.log = log;
    await fs.rm(output, { recursive: true, force: true });
  }
});
