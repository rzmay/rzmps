import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// A long update is caught up in substeps. CPU trails record each substep; GPU trails must record those
// substeps too, instead of restarting from one point.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 60000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/trail-long-update.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const { cpu, gpu } = await page.evaluate(() => window.runTrailLongUpdateChecks());
  console.log(JSON.stringify({ cpu, gpu }));
  assert.equal(cpu.gpuActive, false);
  assert.equal(gpu.gpuActive, true, 'the GPU system simulates on the GPU');
  for (const [name, run] of Object.entries({ cpu, gpu })) {
    assert(run.before.maxSpan > 0.5, `${name}: trails have history before the long update`);
    // The catch-up keeps the last particle lifetime, so trails stay as long as before it.
    assert(run.long.maxSpan > 0.8 * run.before.maxSpan, `${name}: trails keep their history after a long update`);
    assert(run.long.points >= run.long.trails * 4, `${name}: trails have more than a head point each`);
  }
  // Recorded steps follow the noise; history extrapolated from the final motion would be nearly straight.
  assert(gpu.long.points >= 0.7 * cpu.long.points, 'GPU trails record each catch-up step');
  assert(gpu.long.bend > 1 + 0.5 * (cpu.long.bend - 1), 'GPU trail history bends with the noise');
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
