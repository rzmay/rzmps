import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('gas color relaxes to the renderer base tint without darkening or changing density decay',
  { timeout: 60000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '../..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen();
      await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await openFixture(page,
        `http://127.0.0.1:${server.httpServer.address().port}/tests/fluids/fixtures/gas-quality-physics.html`,
        errors);
      const rows = await page.evaluate(() => window.measureColorDissipation());
      console.log('Color relaxation:', rows.map(({ color, rate, diffusion, maximumError }) =>
        ({ color, rate, diffusion, maximumError })));
      assert.deepEqual(errors, []);
      for (const row of rows) {
        assert(row.cells > 100, 'the test must retain a physical cloud');
        assert(row.maximumError < 0.002, JSON.stringify(row));
        assert(Math.abs(row.after.mass / row.before.mass - Math.exp(-0.35)) < 0.005,
          'color relaxation must not affect the configured density decay');
      }
    } finally {
      await browser?.close();
      await server.close();
    }
  });
