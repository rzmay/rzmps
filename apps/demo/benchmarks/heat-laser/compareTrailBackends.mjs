import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Opt-in comparison of trail readback cadence under light and heavy GPU workloads.
const cases = [
  { preset: 'particleTrail', seconds: 4 },
  { preset: 'ribbonTrail', seconds: 4 },
  { preset: 'heatLaser', seconds: 5, sparksGPU: true, gas: false },
  { preset: 'heatLaser', seconds: 16, sparksGPU: true, gas: true },
  { preset: 'heatLaser', seconds: 5, sparksGPU: false, gas: false },
  { preset: 'heatLaser', seconds: 16, sparksGPU: false, gas: true },
];
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
const results = [];
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 120000 }));
  for (const options of cases.filter(options => !process.env.RZMPS_TRAIL_BACKEND
    || options.sparksGPU === (process.env.RZMPS_TRAIL_BACKEND === 'gpu'))) {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openFixture(page,
      `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`, errors,
      { timeout: 30000 });
    const result = await page.evaluate(async ({ options, factoryURL, timerURL }) => {
      const { renderer, scene, camera, lifecycle } = window.laser;
      let system = window.laser.system;
      if (options.preset !== 'heatLaser') {
        system.destroy();
        const { default: factory } = await import(factoryURL);
        system = await factory();
        scene.add(system);
      } else {
        const children = [...system.subSystems.keys()];
        children.find(child => child.name === 'Laser Sparks').gpuProcessing = options.sparksGPU;
        if (!options.gas) {
          const fumes = children.find(child => child.name === 'Laser Fire and Smoke');
          system.removeSubSystem(fumes); fumes.destroy();
        }
        lifecycle.gui({ addFolder() { return this; }, add(object, key) {
          if (key === 'automaticMotion') object[key] = true;
          return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
        } });
      }
      // Keep offscreen target/depth sampling consistent across every case.
      const target = renderer.getRenderTarget(); target.setSize(1280, 800);
      renderer.setSize(1280, 800); camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
      await system.prepare(renderer);
      const systems = [system, ...system.subSystems.keys()];
      const trailOwner = options.preset === 'heatLaser'
        ? systems.find(owner => owner.name === 'Laser Sparks') : system;
      const trail = trailOwner.renderers.find(view => view.constructor.name === 'TrailRenderer');
      const updates = [], reads = [], frames = [], gpu = [], completions = [], pending = [];
      const cpuScopes = {}, wrapped = new WeakSet();
      const observe = (collector, label) => {
        if (!collector || wrapped.has(collector)) return;
        wrapped.add(collector);
        const begin = collector.begin.bind(collector);
        collector.begin = name => {
          const started = performance.now(), end = begin(name);
          return () => {
            (cpuScopes[`${label}/${name}`] ??= []).push({ wall: performance.now(), ms: performance.now() - started });
            end?.();
          };
        };
      };
      for (const module of trailOwner.modules) observe(module.benchmarks, module.constructor.name);
      let frame = 0;
      const update = trail._update.bind(trail);
      trail._update = (...args) => {
        updates.push({ wall: performance.now(), frame, count: args[0].length }); return update(...args);
      };
      const read = trailOwner.selectiveReadback.bind(trailOwner);
      trailOwner.selectiveReadback = (...args) => {
        const started = performance.now(), requestedFrame = frame;
        return read(...args).then(result => {
          reads.push({ wall: performance.now(), ms: performance.now() - started,
            frames: frame - requestedFrame, requested: args[0], live: result.filter(item => item.valid).length });
          return result;
        });
      };
      const { passTimer } = await import(timerURL);
      const timer = renderer.backend.device.features.has('timestamp-query')
        ? passTimer(renderer.backend.device, renderer.backend, () => 'whole frame', { slots: 4 }) : undefined;
      system.start(false);
      const start = performance.now(); let previous = start, probe = start;
      while (performance.now() - start < options.seconds * 1000) {
        await new Promise(requestAnimationFrame);
        const now = performance.now(), elapsed = now - start, interval = now - previous;
        lifecycle.update(interval / 1000); previous = now;
        const timed = frame % 20 === 0 && timer?.start();
        const begin = performance.now(); system.update(); const updateMs = performance.now() - begin;
        await renderer.renderAsync(scene, camera);
        if (timed) pending.push(timer.finish().then(value => gpu.push({ elapsed, ...value })));
        if (now - probe > 500) {
          probe = now; const submitted = performance.now();
          pending.push(renderer.backend.device.queue.onSubmittedWorkDone().then(() =>
            completions.push({ elapsed, ms: performance.now() - submitted })));
        }
        for (const module of trailOwner.modules) observe(module.backend?.benchmarks, 'collisionBackend');
        const gas = system.userData.heatLaser?.gas;
        const fumes = systems.find(owner => owner.name === 'Laser Fire and Smoke');
        frames.push({ elapsed, interval, updateMs, particles: trailOwner.liveParticleCount,
          gasParticles: options.gas ? fumes?.liveParticleCount : undefined,
          residentPages: options.gas ? gas?.brickDiagnostics.resident : undefined,
          residentCapacity: options.gas ? gas?.volumeGrid.capacity : undefined,
          cellWidth: options.gas ? gas?.cellSize : undefined,
          burns: system.userData.heatLaser?.burns.count }); frame++;
      }
      await Promise.all(pending);
      timer?.dispose();
      const summarize = values => {
        values = [...values].sort((a, b) => a - b);
        return values.length ? { count: values.length, p50: values[Math.floor(values.length * 0.5)],
          p95: values[Math.floor(values.length * 0.95)], max: values.at(-1) } : null;
      };
      const warm = frames.filter(row => row.elapsed >= 1500), warmWall = start + 1500;
      const delivery = updates.filter(row => row.wall >= warmWall);
      const result = { options, gpuActive: trailOwner.isGPUProcessingActive,
        capacity: trailOwner.gpuParticleBuffers?.capacity ?? 0,
        frames: summarize(warm.map(row => row.interval)), cpuUpdate: summarize(warm.map(row => row.updateMs)),
        particles: summarize(warm.map(row => row.particles)),
        gasParticles: summarize(warm.map(row => row.gasParticles).filter(Number.isFinite)),
        residentPages: summarize(warm.map(row => row.residentPages).filter(Number.isFinite)),
        cpuScopes: Object.fromEntries(Object.entries(cpuScopes).map(([name, samples]) =>
          [name, summarize(samples.filter(sample => sample.wall >= warmWall).map(sample => sample.ms))])),
        readLatency: summarize(reads.filter(row => row.wall >= warmWall).map(row => row.ms)),
        deliveryInterval: summarize(delivery.slice(1).map((row, index) => row.wall - delivery[index].wall)),
        gpuTime: summarize(gpu.filter(row => row.elapsed >= 1500).map(row => row.totalGPUms)),
        queueCompletion: summarize(completions.filter(row => row.elapsed >= 1500).map(row => row.ms)),
        updates: updates.length, reads: reads.length, readback: trailOwner.gpuSelectiveReadbackStats,
        vertices: trail.geometry.getAttribute('position').count, errors: window.laser.errors,
        raw: { frames, reads, updates, gpu, completions } };
      system.destroy(); await renderer.backend.device.queue.onSubmittedWorkDone(); renderer.dispose();
      return result;
    }, { options, factoryURL: `/@fs${path.resolve(`examples/presets/${options.preset}.js`)}`,
      timerURL: `/@fs${path.resolve('benchmarks/lib/passTimer.js')}` });
    assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
    results.push(result);
    console.log(JSON.stringify({ ...result, raw: undefined }));
    await page.close();
  }
  await writeFile(process.env.RZMPS_TRAIL_BACKEND_TRACE ?? '/tmp/heat-laser-trail-backends.json',
    JSON.stringify(results, null, 2));
} finally { await browser?.close(); await server.close(); }
