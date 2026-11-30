import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Internal real-RAF acceptance of shared-channel noise consumers; no quality/preset overrides.
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 180000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openFixture(page,
    `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`, errors);
  const result = await page.evaluate(async timerURL => {
    const { passTimer } = await import(timerURL);
    const { renderer, system, scene, camera, THREE, lifecycle } = window.laser;
    renderer.getRenderTarget().setSize(2560, 1600);
    renderer.setSize(1280, 800); camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
    const demo = system.userData.heatLaser;
    lifecycle.gui({ addFolder() { return this; }, add(object, key) {
      if (key === 'automaticMotion') object[key] = true;
      return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
    } });
    for (let frame = 0; frame < 600; frame++) {
      await new Promise(requestAnimationFrame);
      const time = frame / 60;
      demo.aimAt(new THREE.Vector3(Math.sin(time * 3.25) * 3.5, 2.6 + Math.sin(time * 4.75) * 1.8, -3));
      lifecycle.update(1 / 60); system.advanceFrames(1, 1 / 60);
      await renderer.renderAsync(scene, camera);
    }
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const fumes = [...system.subSystems.keys()].find(child => child.name === 'Laser Fire and Smoke');
    let stage = 'scene', frame;
    const span = demo.gas.benchmarks.span.bind(demo.gas.benchmarks);
    demo.gas.benchmarks.span = (name, callback, ...args) => span(name, () => {
      const previous = stage; stage = `gas/${name}`;
      try { return callback(); } finally { stage = previous; }
    }, ...args);
    for (const module of system.modules.filter(candidate => candidate.constructor.name === 'TransformByNoise')) {
      const modify = module.modify.bind(module);
      module.modify = (...args) => {
        const start = performance.now();
        try { return modify(...args); }
        finally { if (frame) frame.noiseCPU += performance.now() - start; }
      };
    }
    const advance = system._advanceSimulationStep.bind(system);
    system._advanceSimulationStep = (...args) => {
      if (frame) { frame.steps++; frame.executedDt += system.deltaTime; }
      return advance(...args);
    };
    const timer = passTimer(renderer.backend.device, renderer.backend, () => stage, { slots: 4 });
    const frames = [], samples = [], pending = [], queueLag = [];
    system.start(false);
    const start = performance.now(); let previous = start;
    while (performance.now() - start < 10000) {
      await new Promise(requestAnimationFrame);
      const now = performance.now(), elapsed = now - start, dt = (now - previous) / 1000;
      lifecycle.update(dt);
      demo.aimAt(new THREE.Vector3(Math.sin(elapsed / 1000 * 3.25) * 3.5,
        2.6 + Math.sin(elapsed / 1000 * 4.75) * 1.8, -3));
      frame = { elapsed, interval: now - previous, noiseCPU: 0, steps: 0, executedDt: 0 };
      previous = now;
      const timed = frames.length % 15 === 0 && timer.start(), cpu = performance.now();
      system.update(); frame.cpu = performance.now() - cpu; frame.requestedDt = system.deltaTime;
      await renderer.renderAsync(scene, camera);
      if (timed) pending.push(timer.finish().then(sample => samples.push({ elapsed, sample })));
      if (frames.length % 60 === 0) {
        const queued = performance.now();
        pending.push(renderer.backend.device.queue.onSubmittedWorkDone()
          .then(() => queueLag.push(performance.now() - queued)));
      }
      frames.push(frame); frame = undefined;
    }
    await Promise.all(pending);
    timer.dispose();
    const target = renderer.getRenderTarget();
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
    const canvas = document.createElement('canvas'); canvas.width = target.width; canvas.height = target.height;
    const imageData = new ImageData(new Uint8ClampedArray(pixels), target.width, target.height);
    canvas.getContext('2d').putImageData(imageData, 0, 0);
    return { frames, samples, queueLag,
      decals: demo.burns.count + demo.scorches.count, particles: fumes.liveParticleCount,
      pages: demo.gas.brickDiagnostics.resident, cellWidth: demo.gas.cellSize,
      image: canvas.toDataURL('image/png'), errors: window.laser.errors };
  }, `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  await writeFile('/tmp/noise-consumer-heat-laser.png', Buffer.from(result.image.split(',')[1], 'base64'));
  delete result.image;
  const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  const warm = result.frames.filter(frame => frame.elapsed > 2000);
  const gpu = result.samples.filter(row => row.elapsed > 2000).map(row => row.sample);
  const stages = [...new Set(gpu.flatMap(row => Object.keys(row.stageGPUms)))];
  const intervals = warm.map(row => row.interval).toSorted((a, b) => a - b);
  const summary = { frames: warm.length, interval: median(intervals),
    meanInterval: intervals.reduce((a, b) => a + b, 0) / intervals.length,
    p95: intervals[Math.floor(intervals.length * 0.95)],
    queueLag: median(result.queueLag),
    cpu: median(warm.map(row => row.cpu)), noiseCPU: median(warm.map(row => row.noiseCPU)),
    steps: median(warm.map(row => row.steps)), gpu: median(gpu.map(row => row.totalGPUms)),
    compute: median(gpu.map(row => row.computeGPUms)), render: median(gpu.map(row => row.renderGPUms)),
    stages: Object.fromEntries(stages.map(stage => [stage, median(gpu.map(row => row.stageGPUms[stage] ?? 0))])) };
  console.log(JSON.stringify({ summary, decals: result.decals, particles: result.particles,
    pages: result.pages, cellWidth: result.cellWidth }));
  await writeFile('/tmp/noise-consumer-heat-laser.json', JSON.stringify({ ...result, summary }, null, 2));
} finally { await browser?.close(); await server.close(); }
