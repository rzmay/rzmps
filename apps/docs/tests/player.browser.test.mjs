import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { parse, compileScript } from '@vue/compiler-sfc';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test(
  'documentation player stays on its poster for reduced motion, plays explicitly, and pauses offscreen',
  { timeout: 30000 },
  async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-player-test-'));
    const source = await fs.readFile(new URL('../.vitepress/theme/ExampleVideo.vue', import.meta.url), 'utf8');
    const { descriptor } = parse(source);
    const component = compileScript(descriptor, { id: 'preview', inlineTemplate: true }).content;
    const hash = 'a'.repeat(64);
    const manifest = (content = 'b') => ({
      version: 1, id: 'fixture', inputHash: hash, format: 'mp4',
      assets: {
        poster: `previews/fixture/${hash}/poster-123-1-b.png`,
        video: `previews/fixture/${hash}/preview-123-1-${content}.mp4`,
      },
      settings: { width: 64, height: 48 },
    });
    let requests = 0, manifestRequests = 0, published = manifest(), unavailable = false, browser;
    const server = createServer(async (req, res) => {
      try {
        if (['/', '/?offscreen'].includes(req.url))
          res.end(
            '<script type="importmap">{"imports":{"vue":"/vue.js",' +
              '"examples/utils/previewMedia.js":"/resolver.js"}}</script' +
              '><div id="app"></div><script type="module">import {createApp} from "vue";import Playe' +
              'r from "/player.js";if(location.search)document.body.style.paddingTop="2000px";' +
              'createApp(Player,{id:"fixture",labe' +
              'l:"Test preview",width:64,height:48}).mount("#app");</script>',
          );
        else if (req.url === '/player.js') {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(component);
        } else if (req.url === '/resolver.js') {
          res.setHeader('Content-Type', 'text/javascript');
          const resolver = await fs.readFile(
            new URL('../../../examples/utils/previewMedia.js', import.meta.url), 'utf8',
          );
          res.end(resolver.replace('30_000', '250').replace(
            'import.meta.env?.VITE_PREVIEW_MEDIA_BASE_URL',
            JSON.stringify(`http://127.0.0.1:${server.address().port}`),
          ));
        } else if (req.url === '/previews/fixture/manifest.json') {
          manifestRequests++;
          if (unavailable) res.writeHead(404).end();
          else res.setHeader('Content-Type', 'application/json').end(JSON.stringify(published));
        } else if (req.url === '/vue.js') {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(await fs.readFile(new URL('../../../node_modules/vue/dist/vue.esm-browser.js', import.meta.url)));
        } else if (['b', 'd'].some(content => req.url ===
          `/previews/fixture/${hash}/preview-123-1-${content}.mp4`)) {
          requests++;
          res.setHeader('Content-Type', 'video/mp4');
          res.end(await fs.readFile(path.join(directory, 'preview.mp4')));
        } else if (req.url === `/previews/fixture/${hash}/poster-123-1-b.png`) {
          res.setHeader('Content-Type', 'image/png');
          res.end(await fs.readFile(path.join(directory, 'poster.png')));
        } else res.writeHead(404).end();
      } catch (error) {
        res.writeHead(500).end(error.message);
      }
    });
    try {
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=64x48:rate=6',
          '-t',
          '1',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          path.join(directory, 'preview.mp4'),
        ],
        { timeout: 10000 },
      );
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          path.join(directory, 'preview.mp4'),
          '-frames:v',
          '1',
          path.join(directory, 'poster.png'),
        ],
        { timeout: 10000 },
      );
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: 'load' });
      await page.waitForSelector('video');
      assert.equal(requests, 0);
      assert.ok(manifestRequests > 0);
      assert.equal(await page.$eval('video', v => v.paused && !v.hasAttribute('autoplay')), true);
      assert.equal(await page.$('button'), null, 'native controls replace the redundant preview button');
      assert.equal(await page.$eval('video', v => v.controls && v.muted), true);
      // The source must exist even in reduced-motion mode so the native play control works.
      assert.ok(await page.$eval('video', v => v.src.endsWith('/preview-123-1-b.mp4')));
      await page.$eval('video', v => v.play());
      await page.waitForFunction(
        () => !document.querySelector('video').paused && document.querySelector('video').currentTime > 0,
      );
      assert.ok(requests > 0);
      await page.evaluate(() => {
        document.body.style.paddingTop = '2000px';
        window.scrollTo(0, 0);
      });
      await page.waitForFunction(() => document.querySelector('video').paused);
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
      await page.$eval('video', v => v.scrollIntoView());
      await page.waitForFunction(() => !document.querySelector('video').paused);
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.waitForFunction(() => document.querySelector('video').paused);
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
      // Allow the visibility observer to settle before recording request counts.
      await page.$eval('figure', v => v.scrollIntoView());
      await page.waitForFunction(() => !document.querySelector('video').paused);
      const previousRequests = requests;
      const previousManifests = manifestRequests;
      await page.goto(`http://127.0.0.1:${server.address().port}/?offscreen`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelector('[role="status"]'));
      assert.equal(requests, previousRequests, 'an initially offscreen video must not fetch media');
      assert.equal(manifestRequests, previousManifests, 'offscreen players must not fetch manifests');
      assert.ok(await page.$('[role="status"]'));
      await page.$eval('figure', v => v.scrollIntoView());
      await page.waitForSelector('video');
      await page.waitForFunction(() => !document.querySelector('video').paused);
      assert.ok(requests > previousRequests);
      unavailable = true;
      const beforeFailure = manifestRequests;
      await page.waitForResponse(response => response.status() === 404 &&
        response.url().endsWith('manifest.json'));
      assert.ok(manifestRequests > beforeFailure);
      assert.ok(await page.$eval('video', v => v.src.endsWith('preview-123-1-b.mp4')));
      unavailable = false;
      published = { ...manifest('d'), previous: manifest() };
      await page.waitForFunction(() => document.querySelector('video')?.src.endsWith('preview-123-1-d.mp4'));
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
      await page.$eval('video', v => v.pause());
      await page.waitForResponse(response => response.url().endsWith('manifest.json'));
      assert.equal(await page.$eval('video', v => v.paused), true, 'refresh respects a pause from native controls');
      await page.$eval('video', v => v.play());
      // A newly published but unavailable asset must fall back to the previously playing preview.
      published = { ...manifest('c'), previous: manifest('d') };
      await page.waitForResponse(response => response.url().endsWith('preview-123-1-c.mp4'));
      await page.waitForFunction(() => document.querySelector('video')?.src.endsWith('preview-123-1-d.mp4'));
      assert.deepEqual(errors, []);
      await page.screenshot({ path: 'tests/output/preview-player.png' });
      await page.goto(`http://127.0.0.1:${server.address().port}/?offscreen`);
      unavailable = true;
      const missing = page.waitForResponse(response => response.status() === 404 &&
        response.url().endsWith('manifest.json'));
      await page.$eval('figure', v => v.scrollIntoView());
      await missing;
      assert.ok(await page.$('[role="status"]'));
      unavailable = false;
      published = manifest();
      await page.waitForSelector('video');
    } finally {
      await browser?.close();
      await new Promise(resolve => server.close(resolve));
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);
