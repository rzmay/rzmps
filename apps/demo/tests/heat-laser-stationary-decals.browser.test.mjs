import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';

test('point-origin beam stays stationary while movement and dual-layer reheating remain independent',
  { timeout: 90000 }, async () => {
    const server = await createServer({ root: path.resolve(import.meta.dirname, '..'),
      server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    let browser;
    try {
      await server.listen();
      await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`);
      await page.waitForFunction(() => window.ready, { timeout: 60000 });
      const result = await page.evaluate(async () => {
        const { system, THREE } = window.laser;
        const demo = system.userData.heatLaser;

        // Isolate decal lifecycle; leave the actual beam's render-time position noise enabled.
        for (const child of [...system.subSystems.keys()]) {
          system.removeSubSystem(child);
          child.destroy();
        }
        demo.aimAt(new THREE.Vector3(-3, 2, -3));
        const sample = demo.burns.pathSampler.sample;
        let travel = 0, candidates = 0, switches = 0, previous, receiver;
        demo.burns.pathSampler.sample = function* (hit, rate) {
          if (previous && receiver === hit.object) travel += previous.distanceTo(hit.point);
          if (receiver && receiver !== hit.object) switches++;
          previous = hit.point.clone();
          receiver = hit.object;
          for (const candidate of sample.call(this, hit, rate)) {
            candidates++;
            yield candidate;
          }
        };

        // Accelerated logical-time coverage, not a frame-pacing/performance measurement.
        const windows = [];
        let renewed;
        for (let frame = 0; frame < 1800; frame++) {
          if (frame === 20) {
            for (const view of [demo.burns, demo.scorches]) view.decals[0].age = demo.controls.baseLifetime - 0.1;
          }
          system.advanceFrames(1, 1 / 60);
          if (frame === 20) renewed = [demo.burns, demo.scorches].map(view => view.decals[0].age);
          if (frame % 120 !== 119) continue;
          windows.push({ seconds: (frame + 1) / 60, candidates,
            burns: demo.burns.count, scorches: demo.scorches.count });
          await new Promise(requestAnimationFrame);
        }
        const hot = demo.burns.decals.filter(decal => decal.age < 1 / 60).length;
        const stationaryTravel = travel;

        // Sweeping over an already-hot mark must still place new marks along the path.
        for (let frame = 1; frame <= 120; frame++) {
          demo.aimAt(new THREE.Vector3(-3 + frame / 60, 2, -3));
          system.advanceFrames(1, 1 / 60);
        }
        for (let frame = 0; frame < 30; frame++) system.advanceFrames(1, 1 / 60);
        const moved = { burns: demo.burns.count, scorches: demo.scorches.count };
        // Count path candidates for the stroke itself. Beams still in flight after the laser is disabled
        // end in deaths without accepted contacts, which deliberately start new strokes.
        const strokeCandidates = candidates;
        demo.controls.enabled = false;
        for (let frame = 0; frame < 540; frame++) system.advanceFrames(1, 1 / 60);
        return { windows, travel, stationaryTravel, moved, candidates: strokeCandidates, switches, hot, renewed,
          rate: demo.controls.rateOverDistance,
          remaining: demo.burns.count + demo.scorches.count, errors: window.laser.errors };
      });
      assert.deepEqual(errors, []);
      assert.deepEqual(result.errors, []);
      assert.equal(result.switches, 0, 'all candidates must stay on one receiver');
      assert.equal(result.candidates, 1 + Math.floor(result.travel * result.rate + 1e-9));
      assert(result.stationaryTravel < 1e-8, 'render-time noise must not move stationary collision points');
      for (const window of result.windows) {
        assert.equal(window.burns, 1, 'a held beam must not accumulate burns');
        assert.equal(window.scorches, 1, 'a held beam must not accumulate scorches');
      }
      assert(result.candidates > 1, 'real movement must earn new placements');
      assert.equal(result.moved.burns, result.candidates, 'reheating must not suppress moving burn placement');
      assert.equal(result.moved.scorches, result.candidates, 'reheating must not suppress moving scorch placement');
      assert(result.renewed.every(age => age < 1 / 60), 'contact renews both burn and scorch cooling clocks');
      assert(result.hot >= 1, 'contact keeps a burn hot');
      assert.equal(result.remaining, 0, 'all marks expire after contact stops');
    } finally {
      await browser?.close();
      await server.close();
    }
  });
