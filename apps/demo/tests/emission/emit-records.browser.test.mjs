import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// Record emission on GPU-owned systems, seeded GPU emission, and GPU memory across create/destroy cycles.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true,
    args: [...browserLaunchOptions('test').args, '--enable-unsafe-webgpu'], protocolTimeout: 45000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/emit-records.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const result = await page.evaluate(() => window.runEmitRecordsChecks());
  console.log(JSON.stringify(result));
  assert.equal(result.active, true);
  assert.equal(result.returned, 48);
  assert.equal(result.activeMatches, true, 'staged record births carry their attributes to the GPU');
  assert.equal(result.persistentSources, 0);
  assert.equal(result.stillAlive, 48);
  assert.equal(result.earlyMatches, true, 'records emitted before activation join the initial upload');
  assert.equal(result.capacityAlive, 16, 'births beyond free GPU capacity are dropped');
  assert.equal(result.seedCount, 32);
  assert.equal(result.sameSeed, true);
  assert.equal(result.differentSeed, true);
  assert.equal(result.sameSeedSurface, true);
  assert.equal(result.sameSeedVertices, true);
  const memory = await page.evaluate(() => window.runLifecycleMemoryChecks());
  assert.deepEqual(memory.leaked, [], 'storage buffers created during the cycles are released');
  for (const key of ['storageAttributes', 'textures', 'attributes']) {
    assert.equal(memory.after[key], memory.before[key], `${key} after repeated create/destroy`);
  }
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
