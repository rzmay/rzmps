import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startSiteDev } from '../../../../scripts/site/dev.mjs';
import { openFixture } from '../fluids/openFixture.mjs';

// WebGL preparation compiles the sprite program and uploads loaded textures before the first draw;
// renderers release only the textures and materials they created.
const site = await startSiteDev({ port: 0, host: '127.0.0.1' });
await site.demo.watcher.close();
let browser;
try {
  browser = await puppeteer.launch(browserLaunchOptions('test', { headless: true, protocolTimeout: 45000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const file = path.resolve(import.meta.dirname, 'fixtures/webgl-prepare.html');
  await openFixture(page, `http://127.0.0.1:${site.demo.httpServer.address().port}/@fs${file}`, errors);
  const result = await page.evaluate(() => window.runWebGLPrepareChecks());
  console.log(JSON.stringify(result));
  assert(result.prepared > result.before, 'prepare compiles programs');
  assert.equal(result.afterRender, result.prepared, 'the first draw compiles nothing new');
  assert.equal(result.uploaded, true, 'loaded textures are uploaded');
  assert.equal(result.particlesBeforeUpdate, 0, 'prepare does not emit');
  assert(result.particles > 0);
  assert.equal(result.aliases, true);
  assert.deepEqual(await page.evaluate(() => window.runOwnershipChecks()),
    ['spriteLoaded', 'trailMaterial', 'trailTexture']);
  assert.deepEqual(errors, []);
} finally { await browser?.close(); await site.close(); }
