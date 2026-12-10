import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// Readback renderers on a GPU-simulated system must see transient modifiers, as they do on the CPU.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 60000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/trail-gpu-color.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const results = await page.evaluate(() => window.runTrailColorChecks());
  console.log(JSON.stringify(results));
  for (const birth of ['#ffffff', '#0000ff']) {
    const cpu = results[`${birth}/cpu`], gpu = results[`${birth}/gpu`];
    assert.equal(cpu.gpuActive, false);
    assert.equal(gpu.gpuActive, true, `${birth}: the GPU system simulates on the GPU`);
    assert(cpu.trails > 0 && gpu.trails > 0, `${birth}: both systems have trails`);
    assert.deepEqual(gpu.colors, cpu.colors, `${birth}: GPU trails inherit the modified color`);
    assert.deepEqual(gpu.alphas, cpu.alphas, `${birth}: GPU trails inherit the modified alpha`);
  }
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
