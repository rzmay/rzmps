import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { openFixture } from './fluids/openFixture.mjs';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test('simplex noise preserves CPU/GPU parity, quality and independent continuous time',
  { timeout: 90000 }, async () => {
  const server = await createServer({ root: path.resolve('apps/demo'),
    server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); await server.watcher.close();
    browser = await puppeteer.launch(browserLaunchOptions('test'));
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openFixture(page,
      `http://127.0.0.1:${server.httpServer.address().port}/benchmarks/noise/fixture.html`, errors);
    const result = await page.evaluate(async () => {
      const { renderer, THREE, tsl, gpu, generateGPUParticleNoise, generateParticleNoise,
        simplex3, simplex4 } = window.noiseBenchmark;
      const { Fn, instanceIndex, storage, vec4 } = tsl;
      const count = 4096, points = new Float32Array(count * 4);
      let seed = 23456;
      const random = () => {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        return (seed >>> 0) / 2 ** 32;
      };
      for (let i = 0; i < count; i++) {
        const scale = i < 4000 ? 64 : 16384;
        points.set([(random() - 0.5) * scale, (random() - 0.5) * scale,
          (random() - 0.5) * scale, (random() - 0.5) * 128], i * 4);
      }
      const input = new gpu.StorageBufferAttribute(points, 4);
      const output = new gpu.StorageBufferAttribute(new Float32Array(count * 4), 4);
      const source = storage(input, 'vec4', count), target = storage(output, 'vec4', count);
      const rows = [];
      for (const octaves of [1, 2, 4]) {
        const settings = { octaves, frequency: 1.25, lacunarity: 2, persistence: 0.5,
          time: 0, offset: new THREE.Vector3(0.5, -1, 2) };
        const node = Fn(() => {
          const point = source.element(instanceIndex);
          const sample = generateGPUParticleNoise(point.xyz, settings, point.w);
          target.element(instanceIndex).assign(vec4(sample.noise, sample.noise4d, 0, 0));
        })().compute(count);
        renderer.compute(node);
        const values = new Float32Array(await renderer.getArrayBufferAsync(output));
        let maximum = 0, largeMaximum = 0;
        for (let i = 0; i < count; i++) {
          settings.time = points[i * 4 + 3];
          const cpu = generateParticleNoise(new THREE.Vector3(...points.slice(i * 4, i * 4 + 3)), settings);
          for (const [channel, key] of [[0, 'noise'], [1, 'noise4d']]) {
            const error = Math.abs(values[i * 4 + channel] - cpu[key]);
            if (i < 4000) maximum = Math.max(maximum, error); else largeMaximum = Math.max(largeMaximum, error);
          }
        }
        rows.push({ octaves, maximum, largeMaximum }); node.dispose();
      }
      let mean3 = 0, mean4 = 0, square3 = 0, square4 = 0, continuity = 0, temporalDifference = 0;
      const axisEnergy = [0, 0, 0], axisEnergy4 = [0, 0, 0], samples = 20000;
      for (let i = 0; i < samples; i++) {
        const x = random() * 128 - 64, y = random() * 128 - 64, z = random() * 128 - 64, time = random() * 32;
        const a = simplex3(x, y, z), b = simplex4(x, y, z, time);
        mean3 += a; mean4 += b; square3 += a * a; square4 += b * b;
        for (let axis = 0; axis < 3; axis++) {
          const d = simplex3(x + (axis === 0 ? 0.01 : 0), y + (axis === 1 ? 0.01 : 0),
            z + (axis === 2 ? 0.01 : 0)) - a;
          axisEnergy[axis] += d * d;
          const d4 = simplex4(x + (axis === 0 ? 0.01 : 0), y + (axis === 1 ? 0.01 : 0),
            z + (axis === 2 ? 0.01 : 0), time) - b;
          axisEnergy4[axis] += d4 * d4;
        }
        continuity = Math.max(continuity, Math.abs(simplex4(x, y, z, time + 0.0001) - b));
        temporalDifference += Math.abs(simplex4(x, y, z, time + 289) - b);
      }
      const settings = { octaves: 4, frequency: 1, lacunarity: 2, persistence: 0,
        time: 0.3, offset: new THREE.Vector3() };
      const point = new THREE.Vector3(0.2, -1.1, 0.8);
      const zeroAmplitude = generateParticleNoise(point, settings);
      settings.octaves = 1;
      const single = generateParticleNoise(point, settings);
      input.dispose(); output.dispose();
      return { rows, mean3: mean3 / samples, mean4: mean4 / samples,
        variance3: square3 / samples, variance4: square4 / samples,
        isotropy: Math.max(...axisEnergy) / Math.min(...axisEnergy),
        isotropy4: Math.max(...axisEnergy4) / Math.min(...axisEnergy4), continuity,
        temporalDifference: temporalDifference / samples, zeroAmplitude, single };
    });
    console.log('Simplex validation:', JSON.stringify(result));
    assert.deepEqual(errors, []);
    for (const row of result.rows) {
      assert(row.maximum < 0.0002, `ordinary CPU/GPU mismatch: ${JSON.stringify(row)}`);
      assert(row.largeMaximum < 0.015, `large-coordinate CPU/GPU mismatch: ${JSON.stringify(row)}`);
    }
    assert(Math.abs(result.mean3) < 0.03 && Math.abs(result.mean4) < 0.03);
    assert(result.variance3 > 0.03 && result.variance3 < 0.4);
    assert(result.variance4 > 0.01 && result.variance4 < 0.3);
    assert(result.isotropy < 1.2 && result.isotropy4 < 1.2);
    assert(result.continuity < 0.002);
    assert(result.temporalDifference > 0.1, 'time must not repeat at the old permutation period');
    assert.deepEqual(result.zeroAmplitude, result.single);
  } finally { await browser?.close(); await server.close(); }
});
