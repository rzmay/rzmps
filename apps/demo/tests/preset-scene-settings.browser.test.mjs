import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../scripts/browser/launch.utils.mjs';
import { openFixture } from './fluids/openFixture.mjs';

test('preset settings share scene editors and moving colliders expose live motion controls',
  { timeout: 60000 }, async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-settings-'));
    const server = await createServer({
      root: path.resolve(import.meta.dirname, '..'),
      cacheDir,
      optimizeDeps: { entries: ['tests/fixtures/guiSettings.html'] },
      server: { port: 0, host: '127.0.0.1' },
      logLevel: 'error',
    });
    let browser;

    try {
      await server.listen();
      await server.watcher.close();
      browser = await puppeteer.launch(browserLaunchOptions('test'));
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
      await openFixture(page, `${origin}/tests/fixtures/guiSettings.html`, errors);

      const result = await page.evaluate(async () => {
        const { THREE, ParticleSystem, ParticleSystemGUI, movingColliders } = window.settingsTest;
        const controls = { strength: 1 };
        const createPreset = () => {
          const system = new ParticleSystem();
          system.userData.controls = controls;
          return system;
        };
        const scene = new THREE.Scene();
        const gui = new ParticleSystemGUI({
          system: createPreset(), scene, presets: { Example: createPreset }, initialPreset: 'Example',
          scenes: { Moving: movingColliders },
        });
        await gui.setScene('Moving');
        const demo = () => gui.contentFolder.folders.find(folder => folder._title === 'Demo');
        const settings = title => demo().folders.find(folder => folder._title === title);
        const titles = demo().folders.map(folder => folder._title);
        const preset = settings('Preset Settings');
        const collapsed = preset._closed;
        preset.controllers[0].setValue(2);

        // Live scene controls independently change travel and animation speed.
        const motion = settings('Scene Settings').controllers;
        const speed = motion.find(controller => controller.property === 'speed');
        const travel = motion.find(controller => controller.property === 'travel');
        const defaults = { speed: speed.getValue(), travel: travel.getValue() };
        const sphere = scene.getObjectByName('Orbiting Sphere');
        travel.setValue(1);
        const narrow = sphere.position.clone().sub(new THREE.Vector3(0, 2.3, 0));
        travel.setValue(2);
        const wide = sphere.position.clone().sub(new THREE.Vector3(0, 2.3, 0));
        speed.setValue(0);
        const stopped = sphere.position.clone();
        gui.update(1);
        const stationary = stopped.equals(sphere.position);
        speed.setValue(3);
        gui.update(1);
        const moved = !stopped.equals(sphere.position);

        await gui.loadPreset('Example');

        // Factory and returned-system callbacks use exactly the scene callback arguments.
        let callbackContext = false;
        createPreset.gui = (folder, activeScene, renderer) => {
          callbackContext = activeScene === scene && renderer === gui.renderer;
          folder.add(controls, 'strength', 0, 4).name('Custom Strength');
        };
        delete gui.system.userData.controls;
        gui.refresh();
        const factoryCallback = settings('Preset Settings').controllers[0]._name === 'Custom Strength';
        gui.system.userData.controls = folder => folder.add(controls, 'strength').name('Instance Strength');
        gui.refresh();
        const instanceCallback = settings('Preset Settings').controllers[0]._name === 'Instance Strength';
        delete gui.system.userData.controls;
        delete createPreset.gui;
        gui.refresh();
        const noEmptyFolder = !settings('Preset Settings');
        const sameScene = gui.currentSceneName === 'Moving' && scene.getObjectByName('Orbiting Sphere') === sphere;
        gui.system.userData.controls = controls;
        gui.refresh();
        window.settingsGUI = gui;

        return { titles, collapsed, strength: controls.strength, defaults,
          travelRatio: wide.length() / narrow.length(), stationary, moved,
          callbackContext, factoryCallback, instanceCallback, noEmptyFolder, sameScene };
      });

      assert.deepEqual(errors, []);
      assert.deepEqual(result.titles, ['Preset Settings', 'Scene Settings']);
      assert.equal(result.collapsed, true);
      assert.equal(result.strength, 2);
      assert.deepEqual(result.defaults, { speed: 2.5, travel: 2 });
      assert.equal(result.travelRatio, 2);
      for (const key of ['stationary', 'moved', 'callbackContext', 'factoryCallback',
        'instanceCallback', 'noEmptyFolder', 'sameScene']) assert.equal(result[key], true, key);
      await page.screenshot({ path: '/tmp/rzmps-preset-scene-settings.png' });
      await page.evaluate(() => {
        window.settingsGUI.destroy();
        window.settingsGUI.system.destroy();
      });
    } finally {
      await browser?.close();
      await server.close();
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
