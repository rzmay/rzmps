import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// Sprites keep facing the camera while their parent group rotates after the shaders were built, on the CPU and
// GPU simulation paths and in local and world simulation space.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 60000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/billboard-rotation.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const results = await page.evaluate(() => window.runBillboardRotationChecks());
  console.log(JSON.stringify(results));
  for (const [name, { reference, gpu, ...rotated }] of Object.entries(results)) {
    assert.equal(gpu, name.startsWith('gpu/'), `${name}: simulation backend`);
    assert(reference > 100, `${name}: the sprite is drawn`);
    for (const [rotation, count] of Object.entries(rotated)) {
      assert(Math.abs(count - reference) <= reference * 0.05,
        `${name} ${rotation}: ${count} pixels, expected ${reference}`);
    }
  }
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
