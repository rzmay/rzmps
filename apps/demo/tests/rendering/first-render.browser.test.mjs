import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// A system advanced before its first render cannot draw in that render, but must draw in the next one without
// another simulation step. Preparing with the renderer, or rendering first, draws in the first render.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 60000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/first-render.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const results = await page.evaluate(() => window.runFirstRenderChecks());
  console.log(JSON.stringify(results));
  assert.equal(Object.keys(results).length, 12);
  for (const [name, [first, second, advanced]] of Object.entries(results)) {
    if (name.endsWith('/advance-first')) assert.equal(first, 0, `${name}: the backend is unknown in the first render`);
    else assert(first > 0, `${name}: draws in the first render`);
    assert(second > 0, `${name}: draws in the second render without another update`);
    assert(advanced > 0, `${name}: draws after a later update`);
  }
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
