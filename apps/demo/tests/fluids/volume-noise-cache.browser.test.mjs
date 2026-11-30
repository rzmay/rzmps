import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('base noise cache preserves neutral masks, animates and retains per-sample appearance while paused',
  { timeout: 60000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '../..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await openFixture(page,
        `http://127.0.0.1:${server.httpServer.address().port}/tests/fluids/fixtures/volume.html?backend=webgpu`,
        errors);
      const result = await page.evaluate(async () => {
        const { volume, renderer, scene } = window.volumeFixture;
        const { gpu, THREE } = window.volumeFixture;
        const { Fn, storage, vec3, vec4, StorageBufferAttribute, float,
          GPUNoiseCache, generateGPUParticleNoise4D } = gpu;
        const cache = new GPUNoiseCache({ resolution: 64 });
        let submissions = 0;
        const compute = renderer.compute.bind(renderer);
        renderer.compute = node => {
          if (node === cache.node) submissions++;
          return compute(node);
        };
        await cache.prepare(renderer);
        cache.update(renderer); cache.update(renderer);
        renderer.compute = compute;
        const continuity = new StorageBufferAttribute(new Float32Array(4), 4);
        const continuous = storage(continuity, 'vec4', 1);
        const settings = { octaves: 2, frequency: 1, lacunarity: 2, persistence: 0.5,
          offset: new THREE.Vector3(), time: 0, cache };
        const continuityNode = Fn(() => {
          const p = vec3(0.7, -1.2, 2.1);
          continuous.element(0).assign(vec4(cache.sample(vec3(-0.00001, 1, 1)),
            cache.sample(vec3(0.00001, 1, 1)), generateGPUParticleNoise4D(p, settings, float(0.99999)),
            generateGPUParticleNoise4D(p, settings, float(1.00001))));
        })().compute(1);
        renderer.compute(continuityNode);
        const continuityValues = new Float32Array(await renderer.getArrayBufferAsync(continuity));
        if (Math.abs(continuityValues[0] - continuityValues[1]) > 0.001
          || Math.abs(continuityValues[2] - continuityValues[3]) > 0.001) {
          throw Error('Base cache must be continuous across spatial and temporal seams');
        }
        continuityNode.dispose(); continuity.dispose(); cache.dispose();
        Object.assign(volume, { dynamicResolution: false, downsample: 1, depthTest: false,
          emissive: 1, threshold: 0.5, range: 0.5,
          densityNoiseStrength: 0, densityNoiseFrequency: 0.4, densityNoiseContrast: 1 });
        const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 320;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const capture = () => {
          context.drawImage(renderer.domElement, 0, 0);
          return context.getImageData(0, 0, 480, 320).data.slice();
        };
        const render = async (resolution, strength) => {
          volume.densityNoiseCacheResolution = resolution;
          volume.densityNoiseStrength = strength;
          await window.renderVolume(['red']);
          await renderer.renderAsync(scene, window.volumeFixture.camera);
          return capture();
        };
        const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
        const neutral = await render(0, 0), neutralCached = await render(32, 0);
        const reference = await render(0, 1), cached = await render(32, 1);
        const cacheBefore = volume.noiseCache;
        volume.densityNoiseContrast = 1.25;
        await render(32, 1);
        const reused = volume.noiseCache === cacheBefore;
        volume.gpuNoiseTime.value += 1;
        await renderer.renderAsync(scene, window.volumeFixture.camera);
        const animated = capture();
        let disposed = 0;
        volume.noiseCache.texture.addEventListener('dispose', () => disposed++);
        const disabled = await render(32, 0);
        await render(0, 0);
        await renderer.backend.device.queue.onSubmittedWorkDone();
        await Promise.resolve();
        return { submissions, reused, neutral: difference(neutral, neutralCached),
          reconstruction: difference(reference, cached),
          animation: difference(cached, animated), refresh: difference(neutral, disabled), disposed,
          detached: volume.noiseCache === undefined };
      });
      console.log('Base cache:', JSON.stringify(result));
      assert.equal(result.submissions, 1, 'base noise is initialized once');
      assert.equal(result.reused, true, 'appearance edits must reuse base noise');
      assert.equal(result.neutral, 0);
      assert(result.reconstruction > 0 && result.reconstruction < 30,
        'periodic base noise is an explicit approximation');
      assert(result.animation > 0.01, 'base noise sampling must advance in time without rebuilding its texture');
      assert.equal(result.refresh, 0, 'paused appearance edits must refresh the mask');
      assert.equal(result.disposed, 1, 'disabling a cache must retire its texture');
      assert.equal(result.detached, true);
      assert.deepEqual(errors, []);
    } finally { await browser?.close(); await server.close(); }
  });
