import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Opt-in frozen-state A/B: shading order, opacity-aware stepping and reconstruction overhead.
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 120000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openFixture(page,
    `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`, errors,
    { timeout: 30000 });
  const result = await page.evaluate(async timerURL => {
    const { passTimer } = await import(timerURL);
    const { renderer, system, scene, camera, THREE } = window.laser;
    const demo = system.userData.heatLaser;
    renderer.getRenderTarget().setSize(2560, 1600);
    renderer.setSize(1280, 800); camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
    for (let frame = 0; frame < 360; frame++) {
      await new Promise(requestAnimationFrame);
      const time = frame / 60;
      demo.aimAt(new THREE.Vector3(Math.sin(time * 1.3) * 3.5, 2.6 + Math.sin(time * 1.9) * 1.8, -3));
      system.advanceFrames(1, 1 / 60); await renderer.renderAsync(scene, camera);
    }
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const fumes = [...system.subSystems.keys()].find(child => child.name === 'Laser Fire and Smoke');
    const volume = fumes.renderers.find(view => view.lightingGrid);
    const state = () => ({ version: demo.gas.getVolumeField().version,
      particleCapacity: fumes.gpuParticleBuffers.capacity, pages: demo.gas.volumeGrid.capacity,
      cellWidth: demo.gas.cellSize, bounds: demo.gas.bounds.toArray?.()
        ?? [demo.gas.bounds.min.toArray(), demo.gas.bounds.max.toArray()] });
    const before = state(), originalSample = volume.sampleVolume;
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'frozen render');
    const results = [];
    const decalMaterials = [...new Set([demo.burns, demo.scorches]
      .flatMap(view => view.decals.flatMap(decal => Array.isArray(decal.mesh.material)
        ? decal.mesh.material : [decal.mesh.material])))];
    const decalImages = [];
    const cases = [
      { name: 'eager', eager: true, scale: 1 },
      { name: 'deferred', scale: 1 },
      { name: 'deferred-repeat', scale: 1 },
      { name: 'eager-repeat', eager: true, scale: 1 },
      { name: 'fixed-steps', scale: 1, stepping: false },
      { name: 'adaptive-steps', scale: 1, stepping: true },
      { name: 'fixed-steps-repeat', scale: 1, stepping: false },
      { name: 'fixed-70-percent', scale: 0.7 },
      { name: 'dynamic-70-percent', scale: 0.7, dynamic: true },
      { name: 'composite-reference', scale: 0.7, reconstruction: false },
      { name: 'composite-fast', scale: 0.7 },
      { name: 'composite-fast-repeat', scale: 0.7 },
      { name: 'composite-reference-repeat', scale: 0.7, reconstruction: false },
      { name: 'dynamic-full', scale: 1, dynamic: true },
      { name: 'fixed-full-repeat', scale: 1 },
      { name: 'decal-alpha-reference', scale: 1, alphaTest: 0, capture: true },
      { name: 'decal-alpha-early', scale: 1, alphaTest: 1e-8, capture: true },
      { name: 'decal-alpha-early-repeat', scale: 1, alphaTest: 1e-8 },
      { name: 'decal-alpha-reference-repeat', scale: 1, alphaTest: 0 },
    ];
    for (const options of cases) {
      for (const material of decalMaterials) {
        const value = options.alphaTest ?? 0;
        if (material.alphaTest !== value) { material.alphaTest = value; material.needsUpdate = true; }
      }
      volume.sampleVolume = options.eager ? function (position, includeColor) {
        return originalSample.call(this, position, includeColor);
      } : originalSample;
      volume.adaptiveStepping = options.stepping ?? false;
      volume.dynamicResolution = options.dynamic ?? false;
      volume.downsample = options.dynamic ? 1 : 1 / options.scale;
      volume.update([], fumes, 0);
      volume.webgpuMaterial.dispose();
      volume.webgpuMaterial = volume.createWebGPUMaterial();
      volume.lowResolutionMaterial?.dispose(); volume.lowResolutionMaterial = undefined;
      volume.dynamicTarget.configure(volume.downsample, !!volume.dynamicResolution);
      volume.dynamicTarget.scale = options.dynamic ? options.scale : 1;
      volume.dynamicTarget.observations = 0;
      volume.dynamicTarget.material.fragmentNode = volume.dynamicTarget.createCompositeNode(
        options.reconstruction !== false);
      volume.dynamicTarget.material.needsUpdate = true;
      const times = [], cpu = [], scales = [];
      for (let draw = 0; draw < 14; draw++) {
        const timed = draw >= 6 && timer.start();
        const started = performance.now(); await renderer.renderAsync(scene, camera);
        if (timed) {
          cpu.push(performance.now() - started);
          times.push(await timer.finish()); scales.push(volume.dynamicTarget.resolutionScale);
        }
      }
      if (options.capture) {
        const target = renderer.getRenderTarget();
        decalImages.push(await renderer.readRenderTargetPixelsAsync(target,
          target.width / 4, target.height / 4, target.width / 2, target.height / 2));
      }
      results.push({ ...options, times, cpu, scales });
    }
    let decalImageDifference = 0;
    for (let index = 0; index < decalImages[0].length; index++) {
      decalImageDifference = Math.max(decalImageDifference, Math.abs(decalImages[0][index] - decalImages[1][index]));
    }
    const after = state();
    timer.dispose();
    return { before, after, results, decalImageDifference, errors: window.laser.errors,
      width: renderer.getRenderTarget().width, height: renderer.getRenderTarget().height };
  }, `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  assert.deepEqual(result.before, result.after, 'all variants use identical physical fields');
  assert(result.decalImageDifference <= 1, 'transparent-only rejection preserves the displayed marks');
  const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  console.log(JSON.stringify({ state: result.before, width: result.width, height: result.height,
    decalImageDifference: result.decalImageDifference,
    results: result.results.map(row => ({ name: row.name, ms: median(row.times.map(time => time.totalGPUms)),
      cpu: median(row.cpu), scales: row.scales })) }));
  await writeFile(process.env.RZMPS_VOLUME_RENDER_TRACE ?? '/tmp/heat-laser-volume-rendering.json',
    JSON.stringify(result, null, 2));
} finally { await browser?.close(); await server.close(); }
