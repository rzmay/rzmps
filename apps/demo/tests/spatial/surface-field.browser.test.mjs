import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// GPU geometry influence and boid surface points must track the exact CPU geometry queries.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true,
    args: [...browserLaunchOptions('test').args, '--enable-unsafe-webgpu'], protocolTimeout: 45000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/surface-field.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const result = await page.evaluate(() => window.runSurfaceFieldChecks());
  console.log(JSON.stringify(result));
  for (const [name, stats] of Object.entries(result.strength)) {
    assert(stats.mean < 0.02, `${name} mean strength error ${stats.mean}`);
    // An inverted effect is binary, so a boundary point between two samples can differ by one.
    if (!name.startsWith('inverted')) assert(stats.max < 0.25, `${name} max strength error ${stats.max}`);
    assert(stats.disagreements < 0.01, `${name} inside disagreement ${stats.disagreements}`);
  }
  for (const [name, stats] of Object.entries(result.falloff)) {
    assert(stats.max < 1e-3, `${name} falloff CPU/GPU difference ${stats.max}`);
  }
  // Samples reach a full unit beyond the geometry; the previous nearest-cell field averaged about twice this.
  assert(result.boid.mean < 0.12, `boid surface point mean error ${result.boid.mean}`);
  assert(result.boid.insideErrors < 0.01, `boid inside disagreement ${result.boid.insideErrors}`);
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
