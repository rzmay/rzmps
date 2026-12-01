import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('moving boundaries conserve gas and create signed fractional pressure demand without a persistent vacuum',
  { timeout: 90000 }, async () => {
    const cache = await fs.mkdtemp(path.join(tmpdir(), 'rzmps-moving-volume-'));
    const server = await createServer({ root: path.resolve(import.meta.dirname, '../..'), cacheDir: cache,
      optimizeDeps: { entries: ['tests/fluids/fixtures/moving-boundary-volume.html'] },
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await openFixture(page, `http://127.0.0.1:${server.httpServer.address().port}`
        + '/tests/fluids/fixtures/moving-boundary-volume.html', errors, { timeout: 30000 });
      const startup = errors.splice(0);
      assert(startup.every(message => message.includes('504 (Outdated Optimize Dep)')), startup.join('\n'));
      const result = await page.evaluate(() => window.runMovingBoundaryVolume());
      await fs.writeFile('/tmp/moving-boundary-volume.json', JSON.stringify({ result, errors }, null, 2));
      console.log(JSON.stringify(result));
      assert.deepEqual(errors, []);
      assert(result.uncoveredFinite, 'uncovered cells must not expose invalid old solid storage');
      for (const row of result.translations) {
        assert.equal(row.nonFinite, 0);
        assert(row.ahead > 0 && row.behind > 0, 'a moving collider displaces gas ahead and draws a trailing wake');
        assert(Math.abs(row.after.mass / row.before.mass - 1) < 0.005, 'boundary handoff preserves mass');
        assert(Math.abs(row.after.heat / row.before.heat - 1) < 0.005, 'boundary handoff preserves heat');
        assert(row.after.colorError < 1e-4);
        assert(Math.abs(row.volumeRate) < 1e-3, 'translation preserves total accessible volume');
        assert.equal(row.stationaryRate, 0);
        assert(row.settledPressure < row.pressurePeak * 0.1, 'projection pressure relaxes when motion stops');
      }
      for (const key of ['ahead', 'behind', 'pressurePeak']) {
        assert(Math.abs(result.translations[0][key] - result.translations[1][key]) < 1e-4,
          `opposite translations must remain symmetric: ${key}`);
      }
      const { partial } = result;
      assert(partial[0].signedPressure > 0 && partial[4].signedPressure < 0);
      assert.equal(partial[2].maxSpeed, 0);
      assert(Math.abs(partial[0].maxSpeed / partial[1].maxSpeed - 2) < 0.01);
      assert(Math.abs(partial[4].maxSpeed / partial[3].maxSpeed - 2) < 0.01);
      assert(Math.abs(partial[0].maxSpeed / partial[4].maxSpeed - 1) < 0.01);
    } finally {
      await browser?.close(); await server.close(); await fs.rm(cache, { recursive: true, force: true });
    }
  });
