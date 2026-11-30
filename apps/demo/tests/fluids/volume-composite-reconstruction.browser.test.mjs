import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './openFixture.mjs';

test('premultiplied volume reconstruction matches four-tap reference across depth edges and vacuum',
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
        const { volume, renderer, scene, camera, system, THREE } = window.volumeFixture;
        Object.assign(volume, { dynamicResolution: false, downsample: 2, emissive: 1,
          densityNoiseStrength: 2, densityNoiseContrast: 2, densityNoiseSpeed: 0,
          generateChildren: false, steps: 96, samplesPerVoxel: 2 });
        const wall = new THREE.Mesh(new THREE.BoxGeometry(0.7, 4, 0.08),
          new THREE.MeshBasicMaterial({ color: '#334455' }));
        wall.position.set(-0.6, 0, 1); scene.add(wall);
        const canvas = document.createElement('canvas'); canvas.width = 480; canvas.height = 320;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const capture = () => {
          context.drawImage(renderer.domElement, 0, 0);
          return context.getImageData(0, 0, 480, 320).data.slice();
        };
        const comparisons = [];
        for (const mode of ['no-depth', 'flat-background', 'silhouette', 'angled', 'inside']) {
          volume.depthTest = mode !== 'no-depth';
          wall.visible = ['silhouette', 'angled'].includes(mode); wall.rotation.y = mode === 'angled' ? 0.6 : 0;
          camera.position.set(-0.5, 0, mode === 'inside' ? 0 : 6); camera.lookAt(-0.5, 0, -1);
          await window.renderVolume(['red']);
          // Settle the newly registered depth capture after camera/receiver changes before freezing the image.
          await renderer.renderAsync(scene, camera);
          const material = volume.dynamicTarget.material, optimized = capture(), fast = material.fragmentNode;
          material.fragmentNode = volume.dynamicTarget.createCompositeNode(false); material.needsUpdate = true;
          await renderer.renderAsync(scene, camera);
          const reference = capture();
          let maximum = 0, changed = 0, visible = 0;
          for (let i = 0; i < optimized.length; i++) {
            maximum = Math.max(maximum, Math.abs(optimized[i] - reference[i]));
            if (Math.abs(optimized[i] - reference[i]) > 2) changed++;
            if (i % 4 !== 3 && optimized[i] > 0) visible++;
          }
          comparisons.push({ mode, maximum, changed, visible });
          material.fragmentNode = fast; material.needsUpdate = true;
        }
        volume.dynamicResolution = false; volume.downsample = 1; volume.update([], system, 0);
        return comparisons;
      });
      console.log('Composite reconstruction:', JSON.stringify(result));
      assert(result.every(row => row.visible > 100));
      assert(result.every(row => row.maximum <= 2 && row.changed === 0));
      assert.deepEqual(errors, []);
    } finally { await browser?.close(); await server.close(); }
  });
