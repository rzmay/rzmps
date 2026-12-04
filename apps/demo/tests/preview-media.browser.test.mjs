import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'vite';
import { createServer } from 'node:http';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test('demo source surface resolves published previews and clears them when selecting a missing preset',
  { timeout: 20000 }, async () => {
    let bundle, browser, requests = 0;
    const hash = 'a'.repeat(64);
    const server = createServer((req, res) => {
      if (req.url.startsWith('/previews/')) {
        requests++;
        if (!req.url.includes('/fire/')) return res.writeHead(404).end();
        return res.setHeader('Content-Type', 'application/json').end(JSON.stringify({
          version: 1, id: 'fire', inputHash: hash, format: 'webm',
          assets: {
            poster: `previews/fire/${hash}/poster-b.png`,
            video: `previews/fire/${hash}/preview-b.webm`,
          },
        }));
      }
      const file = bundle.output.find(file => '/' + file.fileName === req.url);
      const entry = bundle.output.find(file => file.isEntry);
      res.setHeader('Content-Type', file ? 'text/javascript' : 'text/html');
      res.end(file ? file.code : `<div id="root"></div><script type="module" src="/${entry.fileName}"></script>`);
    });
    try {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${server.address().port}`;
      const root = path.resolve(import.meta.dirname, '..');
      bundle = await build({
        root, configFile: path.join(root, 'vite.config.mjs'), logLevel: 'error',
        define: { 'import.meta.env.VITE_PREVIEW_MEDIA_BASE_URL': JSON.stringify(base) },
        plugins: [{
          name: 'preview-link-test',
          resolveId: id => id === 'preview-link-test' ? '\0preview-link-test' : undefined,
          load(id) {
            if (id !== '\0preview-link-test') return;
            return `import React from 'react';
              import {createRoot} from 'react-dom/client';
              import Preview from ${JSON.stringify(path.join(root, 'src/components/PreviewMediaLink.jsx'))};
              const root = createRoot(document.getElementById('root'));
              window.select = id => root.render(React.createElement(Preview, {id, key: id}));
              window.select('fire');`;
          },
        }],
        build: { write: false, sourcemap: false, rollupOptions: { input: 'preview-link-test' } },
      });
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(5000);
      await page.goto(base);
      await page.waitForSelector('a');
      assert.equal(await page.$eval('a', a => a.href), `${base}/previews/fire/${hash}/preview-b.webm`);
      assert.equal(await page.$eval('a', a => a.textContent), 'Video preview');
      assert.equal(requests, 1);
      const missing = page.waitForResponse(response => response.status() === 404 &&
        response.url().includes('/missing/'));
      await page.evaluate(() => window.select('missing'));
      await page.waitForSelector('[role="status"]');
      await missing;
      assert.equal(await page.$('a'), null);
      await page.evaluate(() => window.select('fire'));
      await page.waitForSelector('a');
      assert.equal(requests, 2, 'remounting a cached preset does not request another manifest');
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
