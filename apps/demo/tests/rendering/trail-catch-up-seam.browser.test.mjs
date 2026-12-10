import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// After a long update, GPU trails must match CPU trails on every frame: steps recorded during the catch-up
// carry modified color and alpha, and no older readback lands after them.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 120000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/trail-catch-up-seam.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const results = await page.evaluate(() => window.runTrailCatchUpSeamChecks());
  for (const [name, { gpuActive, frames }] of Object.entries(results)) {
    const flagged = frames.filter(({ colors, alphaError, reversals }) =>
      colors.join() !== '#ff0000' || alphaError >= 0.05 || reversals > 0);
    const flaggedKinds = new Set(flagged.map(check => `${check.colors.join()} alpha ${check.alphaError.toFixed(2)}`));
    console.log(name, frames.length, 'checks', JSON.stringify([...flaggedKinds]));
    assert.equal(gpuActive, name.startsWith('gpu'), `${name}: simulates on the expected backend`);
    frames.forEach(({ colors, alphaError, reversals }, index) => {
      assert.deepEqual(colors, ['#ff0000'], `${name}, check ${index}: trails keep the modified color`);
      assert(alphaError < 0.05, `${name}, check ${index}: trails keep the modified alpha (${alphaError})`);
      assert.equal(reversals, 0, `${name}, check ${index}: trail points stay in step order`);
    });
  }
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
