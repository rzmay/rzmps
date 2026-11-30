import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('early smoke preserves its tint and resolves masked edges with full-strength jitter',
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
        `http://127.0.0.1:${server.httpServer.address().port}/tests/fluids/fixtures/fluid.html`
          + '?example=volumetricSmoke&measureStartup&prepareStartup', errors, { timeout: 45000 });
      const result = await page.evaluate(async () => {
        const { system, renderer, scene, camera, flip: gas } = window.debugFluid;
        const volume = system.renderers.find(view => view.constructor.name === 'VolumeRenderer');
        const samples = volume.samplesPerVoxel, steps = volume.steps, jitter = volume.jitterStrength;
        renderer.setSize(480, 360);
        camera.aspect = 4 / 3;
        camera.updateProjectionMatrix();

        // Exercise initial expansion, then freeze the physical state for matched render comparisons.
        for (let frame = 1; frame < 180; frame++) {
          system.advanceFrames(1, 1 / 60);
          renderer.render(scene, camera);
        }
        const density = new Float32Array(await renderer.getArrayBufferAsync(gas.densityCurrent.value));
        const color = new Float32Array(await renderer.getArrayBufferAsync(gas.colorCurrent.value));
        let colorError = 0, cells = 0;
        for (let i = 0; i < density.length; i += 4) {
          if (density[i] < 0.01) continue;
          cells++;
          for (let channel = 0; channel < 3; channel++) {
            colorError = Math.max(colorError, Math.abs(color[i + channel] / density[i] - 1));
          }
        }

        // Isolate ray sampling from opaque geometry, external lighting and adaptive screen resolution.
        scene.children.filter(object => object !== system && !object.getObjectById(system.id))
          .forEach(object => { object.visible = false; });
        renderer.setClearColor(0);
        volume.emissive = 1;
        volume.dynamicResolution = false;
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 360;
        const context = canvas.getContext('2d');
        const capture = async (count, budget) => {
          volume.samplesPerVoxel = count;
          volume.steps = budget;
          volume.update([], system, 0);
          await renderer.renderAsync(scene, camera);
          context.drawImage(renderer.domElement, 0, 0);
          return context.getImageData(0, 0, 480, 360).data;
        };
        const views = [];
        for (const angle of [0, 0.9]) {
          camera.position.set(5 * Math.sin(angle), 2, 5 * Math.cos(angle));
          camera.lookAt(0, 1, 0);
          const reference = await capture(12, 1024);
          const previous = await capture(2, steps), current = await capture(samples, steps);
          const measure = image => {
            let error = 0, compared = 0, holes = 0;
            for (let i = 0; i < reference.length; i += 4) {
              if (reference[i] < 3 || reference[i] > 110) continue;
              compared++;
              error += (image[i] - reference[i]) ** 2;
              if (image[i] === 0 && reference[i] > 8) holes++;
            }
            return { rmse: Math.sqrt(error / compared), compared, holes };
          };
          views.push({ angle, previous: measure(previous), current: measure(current) });
        }
        return { samples, jitter, colorError, cells, views };
      });
      console.log('Early smoke:', JSON.stringify(result));
      assert.deepEqual(errors, []);
      assert(result.cells > 100 && result.colorError < 0.002, 'white contributors must not darken as gas expands');
      assert.equal(result.jitter, 1, 'preserve full anti-banding jitter');
      for (const view of result.views) {
        assert(view.current.compared > 1000, 'compare the visible cloud, including its fringe');
        assert(view.current.rmse < view.previous.rmse * 0.8, JSON.stringify(view));
        assert(view.current.holes <= view.previous.holes, JSON.stringify(view));
      }
    } finally {
      await browser?.close();
      await server.close();
    }
  });
