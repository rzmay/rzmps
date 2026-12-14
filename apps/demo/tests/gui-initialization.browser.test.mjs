import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test('full demo builds the system GUI, exports code, and switches scenes', { timeout: 90000 }, async () => {
  const server = await createServer({ root: path.resolve(import.meta.dirname, '..'),
    server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    await server.watcher.close();
    browser = await puppeteer.launch(browserLaunchOptions('test'));
    const page = await browser.newPage(), errors = [];
    await page.setViewport({ width: 1280, height: 800 });
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.url().startsWith('https://avatars.githubusercontent.com/')) request.abort();
      else request.continue();
    });
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    await page.goto(`${origin}/?preset=Snow&scene=Checkerboard&renderer=webgl`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.psgui-renderers', { timeout: 30000 });
    assert.equal(await page.$eval('.lil-gui.lil-root', gui => gui.classList.contains('lil-closed')), false,
      'desktop controls remain expanded');
    assert.equal(await page.$eval('.sidebar-toggle', button => button.getAttribute('aria-expanded')), 'true');
    const controls = await page.$$eval('.psgui-system .lil-name', nodes => nodes.map(node => node.textContent));
    assert(controls.includes('Max Catchup'), 'the root GUI must delegate generic value editing');
    assert(controls.includes('Substep Delta Time'));
    assert.deepEqual(errors, [], 'initialization, including initial code export, must complete');

    const liquid = await page.evaluate(async root => {
      const { examples } = await import('/@fs' + root + '/examples/index.js');
      const entries = examples.filter(entry => entry.id === 'flipFluid');
      return { count: entries.length, backend: entries[0]?.previewSettings.backend,
        scene: entries[0]?.previewSettings.scene.metadata.id, source: entries[0]?.sourceUrl,
        last: examples.at(-1).id };
    }, path.resolve(import.meta.dirname, '../../..'));
    assert.deepEqual(liquid, { count: 1, backend: 'webgpu', scene: 'fluidTeapot',
      source: 'https://github.com/rzmay/rzmps/blob/develop/examples/presets/flipFluid.js', last: 'flipFluid' });

    await page.evaluate(() => {
      const scene = [...document.querySelectorAll('.psgui-demo select')].find(select =>
        [...select.options].some(option => option.text === 'Wind'));
      if (!scene) throw new Error('Scene selector is missing');
      scene.value = [...scene.options].find(option => option.text === 'Wind').value;
      scene.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => new URL(location.href).searchParams.get('scene') === 'Wind');
    await page.waitForNetworkIdle();
    await page.waitForSelector('.psgui-renderers');
    assert.deepEqual(errors, [], 'scene replacement must preserve GUI and export initialization');

    await page.click('.sidebar-toggle');
    await page.waitForSelector('#landing-sidebar', { hidden: true });
    assert.ok(await page.evaluate(() =>
      document.querySelector('.sidebar-toggle').getBoundingClientRect().top >
      document.querySelector('.particle-count-monitor').getBoundingClientRect().bottom,
    ), 'collapsed desktop menu sits below the profiler');
    await page.click('.sidebar-toggle');
    await page.waitForSelector('#landing-sidebar', { visible: true });

    await page.setViewport({ width: 390, height: 844 });
    await page.goto(`${origin}/?preset=Snow&scene=Checkerboard&renderer=webgl`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.psgui-renderers');
    assert.equal(await page.$eval('.lil-gui.lil-root', gui => gui.classList.contains('lil-closed')), true,
      'mobile controls start collapsed');
    assert.equal(await page.$eval('.sidebar-toggle', button => button.getAttribute('aria-expanded')), 'false');
    const gaps = await page.evaluate(() => {
      const monitor = document.querySelector('.particle-count-monitor');
      const toggle = document.querySelector('.sidebar-toggle');
      const extra = monitor.appendChild(document.createElement('div'));
      const gap = () => toggle.getBoundingClientRect().top - monitor.getBoundingClientRect().bottom;
      const initial = gap();
      extra.textContent = 'System A\nSystem B\nSystem C';
      const expanded = gap();
      extra.remove();
      return [initial, expanded, gap()];
    });
    assert.ok(gaps.every(gap => gap > 0), `menu stays below changing profiler rows (gaps: ${gaps})`);
    await page.click('.lil-gui.lil-root > .lil-title');
    await page.waitForFunction(() => !document.querySelector('.lil-gui.lil-root').classList.contains('lil-closed'));
    assert.equal(await page.$eval('.lil-gui.lil-root', gui => gui.classList.contains('lil-closed')), false,
      'mobile users can expand the controls');
    assert.deepEqual(errors, [], 'mobile initialization must complete');
  } finally {
    await browser?.close();
    await server.close();
  }
});
