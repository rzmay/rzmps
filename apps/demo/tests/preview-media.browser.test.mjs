import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test('live demo links to documentation and source without listing a video preview', { timeout: 60000 }, async () => {
  const server = await createServer({
    root: path.resolve(import.meta.dirname, '..'),
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  let browser;
  try {
    await server.listen();
    await server.watcher.close();
    browser = await puppeteer.launch(browserLaunchOptions('test'));
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    await page.goto(`${origin}/?preset=Snow&scene=Checkerboard&renderer=webgl`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.preset-attribution-sources a[href="/docs/examples/snow.html"]');
    const sources = await page.$eval('.preset-attribution-sources', element =>
      Array.from(element.children, child => child.textContent.trim()),
    );
    assert.deepEqual(sources, ['Documentation', 'Particle source', 'Scene source']);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
