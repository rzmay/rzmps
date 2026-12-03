import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 180000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await openFixture(page,
    `http://127.0.0.1:${server.httpServer.address().port}/benchmarks/noise/fixture.html`, errors);
  const result = await page.evaluate(async ({ url, baseline }) => {
    const fixture = window.noiseBenchmark;
    const { renderer, tsl, gpu, phase2Reference } = fixture;
    const { passTimer } = await import(url);
    const { Fn, instanceIndex, vec3, vec4, float, storage } = tsl;
    const count = 64 ** 3, attribute = new gpu.StorageBufferAttribute(new Float32Array(count * 4), 4);
    const output = storage(attribute, 'vec4', count);
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'noise phase 2');
    const rows = [];
    for (const dimension of [3, 4]) {
      const scalar = point => dimension === 3 ? phase2Reference.simplex3GPU(point.xyz)
        : phase2Reference.simplex4GPU(point);
      const independent = point => vec3(scalar(point), scalar(point.add(vec4(31.416, 0, 0, 0))),
        scalar(point.add(vec4(0, 31.416, 0, 0))));
      const finite = (point, axis) => scalar(point.add(axis.mul(0.001)))
        .sub(scalar(point.sub(axis.mul(0.001)))).div(0.002);
      const channelPartial = (point, channel, axis) => finite(point.add(channel === 0 ? vec4(0)
        : channel === 1 ? vec4(31.416, 0, 0, 0) : vec4(0, 31.416, 0, 0)), axis);
      const methods = {
        scalar: point => vec4(scalar(point), 0, 0, 0),
        independent: point => vec4(independent(point), 0),
        finiteCurl: point => vec4(
          channelPartial(point, 2, vec4(0, 1, 0, 0)).sub(channelPartial(point, 1, vec4(0, 0, 1, 0))),
          channelPartial(point, 0, vec4(0, 0, 1, 0)).sub(channelPartial(point, 2, vec4(1, 0, 0, 0))),
          channelPartial(point, 1, vec4(1, 0, 0, 0)).sub(channelPartial(point, 0, vec4(0, 1, 0, 0))), 0),
        finite: point => vec4(finite(point, vec4(1, 0, 0, 0)),
          finite(point, vec4(0, 1, 0, 0)), finite(point, vec4(0, 0, 1, 0)), scalar(point)),
      };
      if (!baseline) {
        Object.assign(methods, fixture.phase2Methods(dimension));
      }
      for (const [method, sample] of Object.entries(methods)) {
        const node = Fn(() => {
          const i = instanceIndex;
          const point = vec4(vec3(float(i.mod(64)), float(i.div(64).mod(64)), float(i.div(4096)))
            .mul(0.037).sub(1), 0.37);
          output.element(i).assign(sample(point));
        })().compute(count).setName(`noise.phase2.${dimension}.${method}`);
        await renderer.compileComputeAsync([node]);
        const code = renderer._nodes.getForCompute(node).computeShader;
        rows.push({ dimension, method, count, node, samples: [], code,
          bytes: code.length, variables: (code.match(/\b(?:var|let)\s/g) ?? []).length });
      }
    }
    // Compilation and warmup finish before any measurements; alternating order reduces clock/order bias.
    for (const row of rows) for (let repeat = 0; repeat < 32; repeat++) renderer.compute(row.node);
    await renderer.backend.device.queue.onSubmittedWorkDone();
    for (let round = 0; round < 9; round++) {
      const ordered = round % 2 ? rows.toReversed() : rows;
      for (const row of ordered) {
        timer.start();
        for (let repeat = 0; repeat < 32; repeat++) renderer.compute(row.node);
        row.samples.push((await timer.finish()).totalGPUms / 32);
      }
    }
    for (const row of rows) {
      row.gpu = row.samples.toSorted((a, b) => a - b)[Math.floor(row.samples.length / 2)];
      row.node.dispose(); delete row.node;
    }

    timer.dispose(); attribute.dispose();
    return rows;
  }, { url: `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`, baseline: process.env.NOISE_BASELINE === '1' });
  assert.deepEqual(errors, []);
  for (const row of result) {
    await writeFile(`/tmp/noise-phase2-${row.dimension}-${row.method}.wgsl`, row.code);
    delete row.code;
  }
  await writeFile(process.env.NOISE_OUTPUT ?? '/tmp/noise-phase2.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally { await browser?.close(); await server.close(); }
