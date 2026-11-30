import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 180000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/benchmarks/noise/fixture.html`);
  await page.waitForFunction(() => window.ready === true);
  const rows = await page.evaluate(async ({ url, baseline }) => {
    const { THREE, gpu, tsl, renderer, materialX, generateGPUParticleNoise,
      GPUNoiseCache, permutation, pcg, legacyCache } = window.noiseBenchmark;
    const { passTimer } = await import(url);
    const { Fn, Loop, instanceIndex, vec3, vec4, storage, float, mx_noise_float } = tsl;
    const count = 64 ** 3, output = new gpu.StorageBufferAttribute(new Float32Array(count), 1);
    const destination = storage(output, 'float', count);
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'noise');
    const rows = [];
    for (const workload of ['gas', 'particles']) {
      for (const octaves of [1, 2, 4]) for (const mode of ['static', 'evolving', 'combined']) {
        const settings = { octaves, frequency: 1, lacunarity: 2, persistence: 0.5,
          time: 0.37, offset: new THREE.Vector3() };
        const algorithms = baseline ? ['materialX'] : [
          'materialX', 'materialX-unrolled', 'permutation', 'pcg', 'pcg-loop', 'production',
          'cache64-legacy', 'cache64',
        ];
        for (const algorithm of algorithms) {
          let cache;
          if (algorithm.startsWith('cache64')) {
            cache = algorithm === 'cache64-legacy' ? legacyCache() : new GPUNoiseCache({ resolution: 64 });
            await cache.prepare(renderer);
          }
          const node = Fn(() => {
            const i = instanceIndex;
            const position = workload === 'gas'
              ? vec3(float(i.mod(64)), float(i.div(64).mod(64)), float(i.div(4096))).mul(0.037).sub(1)
              : vec3(float(i.mod(1024)), float(i.mod(997)), float(i.mod(991))).mul(0.137).sub(50);
            let value;
            if (algorithm === 'materialX') {
              value = mode === 'static' ? materialX(position, settings, false)
                : mode === 'evolving' ? materialX(position, settings, true)
                  : materialX(position, settings, false).add(materialX(position, settings, true));
            } else if (algorithm === 'materialX-unrolled' || algorithm === 'cache64-legacy') {
              const staticSample = p => {
                let result = float(0), sum = 0;
                for (let j = 0; j < octaves; j++) {
                  const weight = 0.5 ** j; sum += weight;
                  const base = cache ? cache.sample(p.mul(2 ** j)) : mx_noise_float(p.mul(2 ** j));
                  result = result.add(base.mul(weight));
                }
                return result.div(sum).mul(0.5).add(0.5).clamp(0, 1);
              };
              const evolvingSample = p => {
                const offset = vec3(19.193, 73.719, 41.317), t = 0.37;
                const blend = t * t * t * (t * (t * 6 - 15) + 10);
                return tsl.mix(staticSample(p), staticSample(p.add(offset)), blend);
              };
              value = mode === 'static' ? staticSample(position) : mode === 'evolving'
                ? evolvingSample(position) : staticSample(position).add(evolvingSample(position));
            } else if (['permutation', 'pcg', 'pcg-loop'].includes(algorithm)) {
              const simplex = algorithm === 'permutation' ? permutation : pcg;
              const sample = evolving => {
                const p = position.toVar(), amplitude = float(1).toVar(), result = float(0).toVar();
                if (algorithm === 'pcg-loop') {
                  Loop(octaves, () => {
                    result.addAssign((evolving ? simplex.noise4(vec4(p, settings.time)) : simplex.noise3(p))
                      .mul(amplitude));
                    p.mulAssign(2); amplitude.mulAssign(0.5);
                  });
                } else {
                  for (let j = 0; j < octaves; j++) result.addAssign((evolving
                    ? simplex.noise4(vec4(position.mul(2 ** j), settings.time))
                    : simplex.noise3(position.mul(2 ** j))).mul(0.5 ** j));
                }
                const normalization = 1 / Array.from({ length: octaves }, (_, j) => 0.5 ** j).reduce((a, b) => a + b);
                return result.mul(normalization * 0.5).add(0.5).clamp(0, 1);
              };
              value = mode === 'static' ? sample(false) : mode === 'evolving' ? sample(true)
                : sample(false).add(sample(true));
            } else {
              const values = generateGPUParticleNoise(position, { ...settings, cache });
              value = mode === 'static' ? values.noise : mode === 'evolving' ? values.noise4d
                : values.noise.add(values.noise4d);
            }
            destination.element(i).assign(value);
          })().compute(count);
          const samples = [];
          for (let run = 0; run < 10; run++) {
            const timed = run >= 3 && timer.start();
            for (let dispatch = 0; dispatch < 8; dispatch++) renderer.compute(node);
            if (timed) samples.push((await timer.finish()).totalGPUms / 8);
          }
          rows.push({ workload, octaves, mode, algorithm, count,
            gpu: samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)] });
          node.dispose(); cache?.dispose();
        }
      }
    }
    timer.dispose(); output.dispose();
    return rows;
  }, { url: `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`, baseline: process.env.NOISE_BASELINE === '1' });
  assert.deepEqual(errors, []);
  await writeFile(process.env.NOISE_OUTPUT ?? '/tmp/noise-comparison.json', JSON.stringify(rows, null, 2));
  console.log(JSON.stringify(rows));
} finally { await browser?.close(); await server.close(); }
