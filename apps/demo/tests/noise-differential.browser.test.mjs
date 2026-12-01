import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './fluids/openFixture.mjs';

test('GPU vector, analytic derivative, curl and bitangent match CPU in 3D/4D and across octaves',
  { timeout: 90000 }, async () => {
    const server = await createServer({ root: path.resolve('apps/demo'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await openFixture(page,
        `http://127.0.0.1:${server.httpServer.address().port}/benchmarks/noise/fixture.html`, errors);
      const result = await page.evaluate(async () => {
        const { noiseAPI: api, renderer, THREE, tsl, gpu, phase2Reference } = window.noiseBenchmark;
        const { Fn, storage, vec4, instanceIndex } = tsl;
        const count = 1024, coordinates = new Float32Array(count * 4);
        let state = 4356;
        const random = () => {
          state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
          return (state >>> 0) / 2 ** 32;
        };
        for (let i = 0; i < coordinates.length; i++) coordinates[i] = (random() - 0.5) * 8;
        const input = new gpu.StorageBufferAttribute(coordinates, 4);
        const output = new gpu.StorageBufferAttribute(new Float32Array(count * 20), 4);
        const source = storage(input, 'vec4', count), target = storage(output, 'vec4', count * 5);
        const rows = [];
        for (const dimension of [3, 4]) for (const octaves of [1, 3]) {
          const settings = { octaves, frequency: 1.25, lacunarity: 2, persistence: 0.5,
            time: 0, offset: new THREE.Vector3(0.3, -0.4, 0.1) };
          const node = Fn(() => {
            const p = source.element(instanceIndex), time = dimension === 3 ? null : p.w;
            const index = instanceIndex.mul(5);
            const derivative = api.generateGPUParticleNoiseDerivative(p.xyz, settings, time);
            target.element(index).assign(vec4(api.generateGPUParticleNoiseVector(p.xyz, settings, time), 0));
            target.element(index.add(1)).assign(vec4(derivative.gradient, derivative.value));
            target.element(index.add(2)).assign(vec4(api.generateGPUParticleCurlNoise(p.xyz, settings, time), 0));
            target.element(index.add(3)).assign(vec4(api.generateGPUParticleBitangentNoise(p.xyz, settings, time), 0));
            // The scalar code must preserve the previous phase's field and never acquire derivative work.
            const old = dimension === 3 ? phase2Reference.simplex3GPU(p.xyz) : phase2Reference.simplex4GPU(p);
            const current = dimension === 3 ? api.generateGPUParticleNoise(p.xyz,
              { ...settings, frequency: 1, octaves: 1, offset: new THREE.Vector3() }).noise
              : api.generateGPUParticleNoise4D(p.xyz,
                { ...settings, frequency: 1, octaves: 1, offset: new THREE.Vector3() }, p.w);
            target.element(index.add(4)).assign(vec4(old.mul(0.5).add(0.5).clamp(0, 1), current, 0, 0));
          })().compute(count);
          renderer.compute(node);
          const data = new Float32Array(await renderer.getArrayBufferAsync(output));
          let maximum = 0, scalarError = 0;
          const fields = [0, 0, 0, 0]; let worst;
          for (let i = 0; i < count; i++) {
            const point = new THREE.Vector3(...coordinates.slice(i * 4, i * 4 + 3));
            const time = dimension === 3 ? null : coordinates[i * 4 + 3];
            const derivative = api.generateParticleNoiseDerivative(point, settings, time);
            const vectors = [api.generateParticleNoiseVector(point, settings, time).toArray(),
              [...derivative.gradient.toArray(), derivative.value],
              api.generateParticleCurlNoise(point, settings, time).toArray(),
              api.generateParticleBitangentNoise(point, settings, time).toArray()];
            for (let field = 0; field < vectors.length; field++) for (let component = 0;
              component < vectors[field].length; component++) {
              const expected = vectors[field][component], actual = data[i * 20 + field * 4 + component];
              const error = Math.abs(expected - actual) / (1 + Math.abs(expected));
              fields[field] = Math.max(fields[field], error);
              if (error > maximum) { maximum = error; worst = { i, field, component, expected, actual }; }
            }
            scalarError = Math.max(scalarError, Math.abs(data[i * 20 + 16] - data[i * 20 + 17]));
          }
          rows.push({ dimension, octaves, maximum, scalarError, fields, worst }); node.dispose();
        }
        input.dispose(); output.dispose();
        return rows;
      });
      console.log('Differential parity:', JSON.stringify(result));
      assert.deepEqual(errors, []);
      for (const row of result) {
        assert(row.maximum < 0.001, `differential CPU/GPU mismatch: ${JSON.stringify(row)}`);
        assert(row.scalarError < 1e-6, `scalar regression: ${JSON.stringify(row)}`);
      }
    } finally { await browser?.close(); await server.close(); }
  });
