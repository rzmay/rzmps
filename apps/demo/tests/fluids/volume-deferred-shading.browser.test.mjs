import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('deferred volume appearance preserves masking, color, emissive and custom-module ordering',
  { timeout: 60000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '../..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await openFixture(page,
        `http://127.0.0.1:${server.httpServer.address().port}/tests/fluids/fixtures/volume.html?backend=webgpu`,
        errors);
      const result = await page.evaluate(async () => {
        const { red, volume, camera, renderer, THREE, GasModule, system } = window.volumeFixture;
        const data = new Float32Array(8 ** 3 * 4);
        for (let index = 0; index < data.length; index += 4) {
          const temperature = (index / 4 % 8) / 7;
          data.set([0.15 + temperature * 0.65, temperature, 0.4, 0], index);
          red.color.data.set([0.2 + temperature * 0.8, 0.3, 1 - temperature * 0.5, 0.6], index);
        }
        Object.assign(red.density, { data, channels: 4,
          parameterChannels: { temperature: 1, speed: 2, vorticity: 3 }, version: red.density.version + 1 });
        red.color.version++;
        Object.assign(volume, { dynamicResolution: false, downsample: 1, depthTest: false,
          steps: 96, samplesPerVoxel: 2, densityNoiseSpeed: 0, densityNoiseFrequency: 2,
          densityNoiseContrast: 2, emissive: 2, emissiveByTemperature: [0.2, 0.6],
          emissiveByDensity: [1, 0.5], opacityByTemperature: [0.4, 1.2],
          colorByTemperature: ['#ff8833', '#88ccff'], colorByDensity: ['white', '#cceeff'],
          color: new THREE.Color('#bbbbbb'), jitterStrength: 1 });
        const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 320;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const capture = () => {
          context.drawImage(renderer.domElement, 0, 0);
          return context.getImageData(0, 0, 480, 320).data.slice();
        };
        const comparisons = [];
        for (const scenario of ['plain', 'masked', 'inside', 'custom', 'multiple']) {
          volume.densityNoiseStrength = scenario === 'plain' ? 0 : 2;
          camera.position.set(-0.5, 0, scenario === 'inside' ? 0 : 6);
          camera.lookAt(-0.5, 0, -1);
          const module = scenario === 'custom' ? new GasModule({ modifyRenderGPU(cell, context) {
            context.opacity.mulAssign(cell.color.r);
            cell.color.b.assign(0.7);
            context.emissive.mulAssign(0.5);
          } }) : undefined;
          if (module) system.addModule(module);
          await window.renderVolume(scenario === 'multiple' ? undefined : ['red']);
          const optimized = capture(), retained = volume.webgpuMaterial, original = volume.sampleVolume;
          // Omitting the early-rejection callback selects the unchanged eager/reference path.
          volume.sampleVolume = function (position, includeColor) {
            return original.call(this, position, includeColor);
          };
          volume.webgpuMaterial = volume.createWebGPUMaterial();
          await renderer.renderAsync(window.volumeFixture.scene, camera);
          const reference = capture();
          let maximum = 0, changed = 0, visible = 0;
          for (let i = 0; i < optimized.length; i++) {
            const difference = Math.abs(optimized[i] - reference[i]);
            maximum = Math.max(maximum, difference);
            if (difference > 2) changed++;
            if (i % 4 !== 3 && optimized[i] > 0) visible++;
          }
          comparisons.push({ scenario, maximum, changed, visible });
          volume.webgpuMaterial.dispose(); volume.webgpuMaterial = retained; volume.sampleVolume = original;
          if (module) system.removeModule(module);
        }
        return comparisons;
      });
      console.log('Deferred appearance:', JSON.stringify(result));
      assert(result.every(row => row.visible > 100), 'each comparison must include visible volume');
      assert(result.every(row => row.maximum <= 2 && row.changed === 0), 'preserve eager reference images');
      assert.deepEqual(errors, []);
    } finally { await browser?.close(); await server.close(); }
  });
