import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './fluids/openFixture.mjs';

test('a missed beam death breaks both decal strokes while collision deaths preserve distance interpolation',
  { timeout: 60000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await openFixture(page, `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`,
        errors, { timeout: 30000 });
      const result = await page.evaluate(async library => {
        const { Particle } = await import(library);
        const { system, scene, THREE } = window.laser;
        const { burns, scorches, controls } = system.userData.heatLaser;
        const receiver = scene.userData.wallAndSphere.floor;
        const source = x => new Particle({ position: new THREE.Vector3(x, 1, 2), lifetime: 1,
          tags: ['laser-beam'] });
        const hit = x => {
          const particle = source(x);
          system.notifyCollision(particle, { object: receiver, point: new THREE.Vector3(x, 0, 2),
            normal: new THREE.Vector3(0, 1, 0), impulse: new THREE.Vector3(0, 1, 0), distance: 1 });
          system._notifyDeath(particle);
        };
        hit(-3); hit(-2);
        system._notifyDeath(source(0));
        hit(2); hit(3);
        const rows = [burns, scorches].map(renderer => renderer.decals.map(decal =>
          receiver.localToWorld(decal.position.clone()).x));
        return { rows, controlsExposed: system.userData.controls === controls };
      }, `/@fs${path.resolve('packages/rzmps/build/index.mjs')}`);
      assert.deepEqual(errors, []);
      assert(result.controlsExposed);
      for (const row of result.rows) {
        assert(row.length >= 6, JSON.stringify(row));
        assert(row.every(x => x <= -2 + 1e-5 || x >= 2 - 1e-5), 'no decals may bridge the missed interval');
        assert(row.some(x => Math.abs(x + 2.5) < 1e-5), 'collision deaths retain the original stroke');
        assert(row.some(x => Math.abs(x - 2.5) < 1e-5), 'the new stroke resumes interpolation');
      }
    } finally {
      await browser?.close(); await server.close();
    }
  });
