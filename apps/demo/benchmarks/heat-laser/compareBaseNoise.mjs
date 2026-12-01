import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Internal matched base-noise comparison. Fields, materials, view and ray sample settings stay fixed.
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
    const { renderer, system, scene, camera, THREE, tsl, lifecycle } = window.laser;
    const { mx_fractal_noise_float } = tsl;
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
    const volume = fumes.renderers.find(view => view.lightingGrid);
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'base noise comparison');
    const rows = [];
    let reference;
    for (const option of ['legacy', 'simplex', 'base64', 'simplex-repeat', 'base128', 'legacy-repeat']) {
      volume.densityNoiseCacheResolution = option === 'base64' ? 64 : option === 'base128' ? 128 : 0;
      volume.update([], fumes, 0);
      if (option.startsWith('legacy')) {
        assertOctaves();
        // Benchmark-only reference to the former two-field MaterialX animation.
        volume.noiseCache = {
          sample: point => mx_fractal_noise_float(point, 1, 2, 0.5),
          update() {}, dispose() {},
        };
      } else if (!option.startsWith('base')) volume.noiseCache = undefined;
      volume.webgpuMaterial.dispose(); volume.webgpuMaterial = volume.createWebGPUMaterial();
      let preparation;
      if (option.startsWith('base')) {
        const start = performance.now(), timed = timer.start();
        await volume.noiseCache.prepare(renderer);
        preparation = { wall: performance.now() - start, gpu: timed ? await timer.finish() : null };
      }
      const samples = [];
      for (let draw = 0; draw < 20; draw++) {
        const timed = draw >= 4 && timer.start();
        await renderer.renderAsync(scene, camera);
        if (timed) samples.push(await timer.finish());
      }
      const target = renderer.getRenderTarget();
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
      reference ??= pixels;
      let sum = 0, maximum = 0;
      for (let i = 0; i < pixels.length; i++) {
        const difference = Math.abs(pixels[i] - reference[i]); sum += difference;
        maximum = Math.max(maximum, difference);
      }
      const canvas = document.createElement('canvas'); canvas.width = target.width; canvas.height = target.height;
      canvas.getContext('2d').putImageData(
        new ImageData(new Uint8ClampedArray(pixels), target.width, target.height), 0, 0);
      rows.push({ option, samples, preparation, meanDifference: sum / pixels.length, maximumDifference: maximum,
        image: canvas.toDataURL('image/png') });
    }
    function assertOctaves() {
      if (volume.densityNoiseOctaves !== 1)
        throw Error('Legacy fixture requires one octave for exact matched comparison');
    }
    volume.densityNoiseCacheResolution = 0;
    volume.noiseCache = undefined;
    volume.noiseCacheKey = '';
    volume.update([], fumes, 0);
    volume.webgpuMaterial.dispose(); volume.webgpuMaterial = volume.createWebGPUMaterial();
    timer.dispose();
    return { rows, decals: demo.burns.count + demo.scorches.count, particles: fumes.liveParticleCount,
      pages: demo.gas.brickDiagnostics.resident, cellWidth: demo.gas.cellSize, octaves: volume.densityNoiseOctaves,
      width: 2560, height: 1600, errors: window.laser.errors };
  }, `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const row of result.rows) {
    await writeFile(`/tmp/heat-laser-noise-${row.option}.png`, Buffer.from(row.image.split(',')[1], 'base64'));
    delete row.image;
  }
  const summary = { ...result, rows: result.rows.map(row => ({ ...row, samples: undefined,
    preparation: row.preparation ? { wall: row.preparation.wall,
      gpu: row.preparation.gpu?.totalGPUms } : undefined,
    gpu: median(row.samples.map(sample => sample.totalGPUms)) })) };
  console.log(JSON.stringify(summary));
  await writeFile('/tmp/heat-laser-base-noise.json', JSON.stringify({ ...result, summary }, null, 2));
} finally { await browser?.close(); await server.close(); }
