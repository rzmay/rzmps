import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { spawnSync } from 'node:child_process';
import { capturePreview, parseOptions } from '../../scripts/preview/capture.mjs';

const encoderAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

// This fixture isolates host deadlines from GPU speed and uses the real server/browser lifecycle.
for (const limit of ['initialization', 'idle', 'absolute']) {
  test(
    `prebuilt capture cleans up browser after ${limit} timeout`,
    { timeout: 15000, skip: !encoderAvailable },
    async t => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-watchdog-browser-'));
      const previousSite = process.env.RZMPS_PREVIEW_SITE;
      process.env.RZMPS_PREVIEW_SITE = directory;
      t.after(async () => {
        if (previousSite === undefined) delete process.env.RZMPS_PREVIEW_SITE;
        else process.env.RZMPS_PREVIEW_SITE = previousSite;
        await fs.rm(directory, { recursive: true, force: true });
      });
      await fs.writeFile(
        path.join(directory, 'preview.html'),
        `<script>
      window.rzmpsPreview = { capture: async () => {
        await window.rzmpsPreviewReport({ phase: 'renderer-ready' });
        setInterval(() => window.rzmpsPreviewReport({ phase: 'light-updated', step: 100 }), 10);
        await new Promise(() => {});
      }};
    </script><link rel="icon" href="data:,">`,
      );
      const launch = puppeteer.launch.bind(puppeteer);
      let browser;
      t.mock.method(puppeteer, 'launch', async options => {
        browser = await launch(options);
        return browser;
      });
      const options = parseOptions([
        '--frames=1',
        '--width=64',
        '--height=48',
        '--format=mp4',
        `--output=${path.join(directory, 'capture')}`,
        `--init-timeout-ms=${limit === 'initialization' ? 1 : 10000}`,
        `--progress-timeout-ms=${limit === 'idle' ? 100 : 5000}`,
        `--timeout-ms=${limit === 'absolute' ? 100 : 10000}`,
      ]);
      const failure =
        limit === 'initialization'
          ? /initialization.*timed out|Timed out.*browser/i
          : limit === 'idle'
            ? /no meaningful progress/
            : /Absolute preview capture timed out/;
      await assert.rejects(capturePreview(options), failure);
      if (browser) {
        assert.equal(browser.connected, false);
        assert.ok(browser.process().exitCode !== null || browser.process().signalCode !== null);
      }
      const metadata = JSON.parse(await fs.readFile(path.join(options.output, 'metadata.json'), 'utf8'));
      assert.equal(metadata.status, 'failed');
      if (limit !== 'initialization') {
        assert.equal(metadata.browserDiagnostics.capture.completedFrames, 0);
        assert.equal(metadata.browserDiagnostics.progress.phase, 'renderer-ready');
        assert.equal(metadata.browserDiagnostics.capture.phase, 'light-updated');
      }
    },
  );
}
