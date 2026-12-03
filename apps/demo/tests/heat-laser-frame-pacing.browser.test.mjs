import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './fluids/openFixture.mjs';

test('unthrottled heat laser records real-RAF tails, source latency and GPU completion lag',
  { timeout: 120000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const trace = process.env.RZMPS_HEAT_LASER_PREPARATION_TRACE === '1';
      if (trace) page.on('console', message => console.log(message.text()));
      await openFixture(page, `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`
        + (trace ? '?tracePreparation' : ''), errors, { timeout: 15000 });
      const result = await page.evaluate(async (options) => {
        const { timerURL, moving, continuous, duration, diagnostics, frozenAB, pixelRatio } = options;
        const { passTimer } = await import(timerURL);
        const { system, renderer, scene, camera, lifecycle } = window.laser;
        renderer.setRenderTarget(null); renderer.setPixelRatio(pixelRatio); renderer.setSize(1280, 800);
        camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
        if (moving) lifecycle.gui({ addFolder() { return this; }, add(object, key) {
          if (key === 'automaticMotion') object[key] = true;
          return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
        } });
        const demo = system.userData.heatLaser, children = [...system.subSystems.keys()];
        const fumes = children.find(child => child.name === 'Laser Fire and Smoke');
        const renderGas = demo.gas.renderGPU.bind(demo.gas);
        demo.gas.renderGPU = (...args) => demo.gas.benchmarks.span('renderSourceReconstruction',
          () => renderGas(...args));
        const records = new Map(), frames = [], timings = [], timingErrors = [], completions = [], pending = [];
        const owners = new Map();
        for (const owner of [system, ...children]) {
          owners.set(owner.benchmarks, owner.name);
          owners.set(owner.gpuSimulation.benchmarks, `${owner.name}/GPU`);
          for (const component of [...owner.modules, ...owner.renderers, ...owner.emitters])
            owners.set(component.benchmarks, `${owner.name}/${component.constructor.name}`);
        }
        let stage = 'unscoped', current, frame = 0;
        const prototype = Object.getPrototypeOf(system.benchmarks), originalBegin = prototype.begin;
        const originalSpan = prototype.span;
        prototype.begin = function (name) {
          const previous = stage, label = `${owners.get(this) ?? 'other'}/${name}`;
          stage = label;
          const started = performance.now(), finish = originalBegin.call(this, name);
          return () => {
            const duration = performance.now() - started;
            if (current) current.cpuScopes[label] = (current.cpuScopes[label] ?? 0) + duration;
            if (duration > 5 && current) current.slowScopes.push({ label, duration });
            stage = previous; finish?.();
          };
        };
        // Label submission scopes without enabling extra pressure/transfer diagnostic GPU work.
        prototype.span = function (name, callback) {
          const end = this.begin(name);
          try { return callback(); } finally { end?.(); }
        };
        const timer = renderer.backend.device.features.has('timestamp-query')
          ? passTimer(renderer.backend.device, renderer.backend, () => stage, { slots: 4 }) : null;
        const register = system.registerEmissionSource.bind(system);
        system.registerEmissionSource = data => {
          const source = register(data);
          if (source.tags?.includes('laser-burn')) records.set(source.id, { created: performance.now(), frame });
          return source;
        };
        const bind = fumes.bindParticleSource.bind(fumes);
        fumes.bindParticleSource = (particle, source) => {
          bind(particle, source);
          const record = records.get(source?.id);
          if (record && !record.birth) record.birth = performance.now();
        };
        if (diagnostics) system.benchmarks.start({ maxSamples: 2048 });
        system.start(false);
        const started = performance.now();
        let previous = started, lastProbe = started, lastCompletion = started;
        let previousPipelines = window.laser.pipelineBuilds();
        while (performance.now() - started < duration) {
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          current = { frame, elapsed: now - started, interval: now - previous, slowScopes: [], cpuScopes: {} };
          lifecycle.update((now - previous) / 1000);
          if (continuous) {
            const time = (now - started) / 1000;
            demo.aimAt(new window.laser.THREE.Vector3(Math.sin(time * 1.3) * 3.5,
              2.6 + Math.sin(time * 1.9) * 1.8, -3));
          }
          previous = now;
          const before = window.laser.pipelineBuilds();
          current.backgroundPipelines = before - previousPipelines;
          const timed = frame % 20 === 0 && timer?.start();
          let submission = performance.now();
          system.update();
          current.updateMs = performance.now() - submission;
          submission = performance.now(); stage = 'scene rendering';
          await renderer.renderAsync(scene, camera); stage = 'unscoped';
          current.renderMs = performance.now() - submission;
          current.newPipelines = window.laser.pipelineBuilds() - before;
          current.pipelineFamilies = window.laser.pipelineLabels().slice(before);
          previousPipelines = window.laser.pipelineBuilds();
          current.gpuParticles = fumes.liveParticleCount;
          current.allocatedSlots = fumes.gpuBufferStats.allocated;
          current.populationEstimate = fumes.estimateParticleCount();
          current.packetCapacity = fumes.gpuSimulation._stagedBirthBuffers?.capacity ?? 0;
          current.preparation = fumes.gpuSimulation.particleCapacity ? {
            ...fumes.gpuSimulation.particleCapacity.status, ...fumes.gpuSimulation.particleCapacity.metrics } : null;
          current.allocation = fumes.gpuAllocationStats;
          current.residentCapacity = demo.gas.volumeGrid.capacity;
          current.cpuParticles = [system, ...children].filter(owner => !owner.isGPUProcessingActive)
            .reduce((sum, owner) => sum + owner.liveParticleCount, 0);
          current.secondaryGPUParticles = children.filter(owner => owner !== fumes && owner.isGPUProcessingActive)
            .reduce((sum, owner) => sum + owner.liveParticleCount, 0);
          current.burnDecals = demo.burns.count;
          current.scorchDecals = demo.scorches.count;
          current.decals = current.burnDecals + current.scorchDecals;
          current.residentBricks = demo.gas.brickDiagnostics.resident;
          current.cellWidth = demo.gas.cellSize;
          const backend = demo.gas.particleCollisionBackend;
          if (backend?.benchmarks) owners.set(backend.benchmarks, 'Gas collider BVH');
          current.colliderBVH = { ...backend?.stats };
          current.colliderBakes = demo.gas.fluidColliders.map(collider => collider.gpuField?.texture?.uuid);
          for (const owner of [system, ...children]) for (const module of owner.modules) {
            if (module.backend?.benchmarks) owners.set(module.backend.benchmarks,
              `${owner.name}/${module.backend.constructor.name}`);
          }
          current.completionAgeMs = performance.now() - lastCompletion;
          if (timed) {
            const sampled = frame;
            pending.push(timer.finish().then(gpu => timings.push({ frame: sampled, gpu }))
              .catch(error => timingErrors.push({ frame: sampled, message: error.message })));
          }
          if (now - lastProbe >= 500) {
            lastProbe = now;
            const sampled = frame, submitted = performance.now();
            pending.push(renderer.backend.device.queue.onSubmittedWorkDone().then(() => {
              lastCompletion = performance.now();
              completions.push({ frame: sampled, lagMs: lastCompletion - submitted });
            }));
          }
          frames.push(current); current = undefined; frame++;
        }
        await Promise.all(pending);
        const report = system.benchmarks.stop();
        const renderingAB = [];
        if (frozenAB && timer) {
          // Compare exclusions on the same final fields and full-resolution raymarch settings.
          await renderer.backend.device.queue.onSubmittedWorkDone();
          const volume = fumes.renderers.find(view => view.lightingGrid);
          volume.dynamicResolution = false;
          volume.dynamicTarget.configure(volume.downsample, false);
          const groups = {
            volume: [volume.mesh],
            decals: [...new Set([demo.burns, demo.scorches].flatMap(view => view.decals.map(decal => decal.mesh)))],
            lights: fumes.renderers.find(view => view.lights).lights,
            trails: [system, ...children].flatMap(owner => owner.renderers
              .filter(view => view.ribbonCount !== undefined).map(view => view.mesh)),
          };
          const exclusions = ['none', 'volume', 'none', 'decals', 'none', 'lights', 'none', 'trails', 'none'];
          for (const [block, excluded] of exclusions.entries()) {
            const objects = groups[excluded] ?? [], masks = objects.map(object => object.layers.mask);
            objects.forEach(object => { object.layers.mask = 0; });
            for (let draw = 0; draw < 8; draw++) {
              const timed = draw >= 2 && timer.start();
              stage = 'frozen scene rendering'; await renderer.renderAsync(scene, camera); stage = 'unscoped';
              if (timed) renderingAB.push({ block, excluded, pixelRatio, gpu: await timer.finish() });
            }
            objects.forEach((object, index) => { object.layers.mask = masks[index]; });
          }
        }
        if (frozenAB && timer) {
          for (const ratio of [1, pixelRatio]) {
            renderer.setPixelRatio(ratio);
            for (let draw = 0; draw < 10; draw++) {
              const timed = draw >= 4 && timer.start();
              stage = 'frozen pixel ratio'; await renderer.renderAsync(scene, camera); stage = 'unscoped';
              if (timed) renderingAB.push({ excluded: 'pixel-ratio', pixelRatio: ratio, gpu: await timer.finish() });
            }
          }
        }
        timer?.dispose(); prototype.begin = originalBegin; prototype.span = originalSpan;
        return { frames, timings, timingErrors, completions, report, preparationMs: window.laser.preparationMs,
          renderingAB, settings: { continuous, duration, diagnostics, pixelRatio,
            width: 1280 * pixelRatio, height: 800 * pixelRatio },
          sourceLatency: [...records.entries()].map(([id, record]) => ({ id, ...record,
            latencyMs: record.birth ? record.birth - record.created : null })), errors: window.laser.errors };
      }, { timerURL: `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`,
        moving: process.env.RZMPS_HEAT_LASER_MOVING === '1',
        continuous: process.env.RZMPS_HEAT_LASER_CONTINUOUS === '1',
        duration: Number(process.env.RZMPS_HEAT_LASER_DURATION_MS ?? 16000),
        diagnostics: process.env.RZMPS_HEAT_LASER_DETAILED !== '0',
        frozenAB: process.env.RZMPS_HEAT_LASER_FROZEN_AB === '1',
        pixelRatio: Number(process.env.RZMPS_HEAT_LASER_PIXEL_RATIO ?? 1) });
      await writeFile(process.env.RZMPS_HEAT_LASER_TRACE ?? '/tmp/heat-laser-frame-pacing.json',
        JSON.stringify(result, null, 2));
      const distribution = values => {
        values.sort((a, b) => a - b);
        return { p50: values[Math.floor(values.length * 0.5)], p95: values[Math.floor(values.length * 0.95)],
          p99: values[Math.floor(values.length * 0.99)], max: values.at(-1) };
      };
      console.log('Real-RAF heat laser:', JSON.stringify({ frames: result.frames.length,
        intervals: distribution(result.frames.map(frame => frame.interval)),
        over90ms: result.frames.filter(frame => frame.interval >= 90).length,
        sourceLatency: distribution(result.sourceLatency.map(source => source.latencyMs).filter(v => v != null)),
        completionLag: distribution(result.completions.map(sample => sample.lagMs)) }));
      assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
      assert(result.frames.length > 30);
    } finally { await browser?.close(); await server.close(); }
  });
