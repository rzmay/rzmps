import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Internal render-only material/exclusion comparison; live simulation and source emission are frozen together.
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 180000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openFixture(page,
    `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`, errors);
  const result = await page.evaluate(async ({ timerURL, paletteOnly }) => {
    const { passTimer } = await import(timerURL);
    const { renderer, system, scene, camera, THREE, tsl, lifecycle,
      MeshBasicNodeMaterial, MeshLambertNodeMaterial } = window.laser;
    const { vec3 } = tsl;
    renderer.getRenderTarget().setSize(2560, 1600);
    renderer.setSize(1280, 800); camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
    const demo = system.userData.heatLaser;
    if (paletteOnly) {
      for (const child of [...system.subSystems.keys()]) { system.removeSubSystem(child); child.destroy(); }
      camera.position.set(-2, 3, 1); camera.lookAt(-2, 2.8, -3);
    }
    lifecycle.gui({ addFolder() { return this; }, add(object, key) {
      if (key === 'automaticMotion') object[key] = true;
      return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
    } });
    for (let frame = 0; frame < (paletteOnly ? 90 : 600); frame++) {
      await new Promise(requestAnimationFrame);
      const time = frame / 60;
      demo.aimAt(paletteOnly ? new THREE.Vector3(-2, 2.8, -3)
        : new THREE.Vector3(Math.sin(time * 3.25) * 3.5, 2.6 + Math.sin(time * 4.75) * 1.8, -3));
      lifecycle.update(1 / 60); system.advanceFrames(1, 1 / 60);
      await renderer.renderAsync(scene, camera);
    }
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const fumes = [...system.subSystems.keys()].find(child => child.name === 'Laser Fire and Smoke');
    const volume = fumes?.renderers.find(view => view.lightingGrid);
    const lights = fumes?.renderers.find(view => view.lights).lights ?? [];
    const burns = [...new Set(demo.burns.decals.map(decal => decal.mesh))];
    const scorches = [...new Set(demo.scorches.decals.map(decal => decal.mesh))];
    const materials = new Map([...burns, ...scorches].map(mesh => [mesh, mesh.material]));
    const candidates = new Map([...materials].map(([mesh, source]) => {
      const material = burns.includes(mesh)
        ? new MeshBasicNodeMaterial({ lights: false }) : new MeshLambertNodeMaterial();
      for (const key of ['transparent', 'depthWrite', 'side', 'alphaTest', 'polygonOffset',
        'polygonOffsetFactor', 'polygonOffsetUnits', 'toneMapped', 'opacity', 'map', 'alphaMap']) {
        if (source[key] !== undefined) material[key] = source[key];
      }
      material.color.copy(source.color);
      for (const key of ['contextNode', 'maskNode', 'positionNode', 'opacityNode']) {
        if (source[key]) material[key] = source[key];
      }
      if (burns.includes(mesh)) {
        material.colorNode = vec3(0);
        material.emissiveNode = source.emissiveNode;
      }
      return [mesh, material];
    }));
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'decal comparison');
    const rows = [];
    let reference;
    const cameraTarget = renderer.getRenderTarget();
    for (const option of (paletteOnly ? [] : [
      'baseline', 'hide-burns', 'hide-scorches', 'baseline-repeat', 'unlit-burns',
      'baseline-middle', 'lambert-scorches', 'alpha-0.01', 'four-lights', 'baseline-final',
    ])) {
      const hidden = option === 'hide-burns' ? burns : option === 'hide-scorches' ? scorches : [];
      const masks = hidden.map(mesh => mesh.layers.mask);
      hidden.forEach(mesh => { mesh.layers.mask = 0; });
      const visibilities = lights.map(light => light.visible);
      if (option === 'four-lights') lights.slice(4).forEach(light => { light.visible = false; });
      for (const [mesh, material] of materials) {
        mesh.material = (option === 'unlit-burns' && burns.includes(mesh))
          || (option === 'lambert-scorches' && scorches.includes(mesh)) ? candidates.get(mesh) : material;
        const alphaTest = option === 'alpha-0.01' ? 0.01 : 1e-8;
        if (material.alphaTest !== alphaTest) { material.alphaTest = alphaTest; material.needsUpdate = true; }
      }
      const samples = [];
      for (let draw = 0; draw < 12; draw++) {
        const timed = draw >= 4 && timer.start();
        await renderer.renderAsync(scene, camera);
        if (timed) samples.push(await timer.finish());
      }
      const pixels = await renderer.readRenderTargetPixelsAsync(cameraTarget, 0, 0,
        cameraTarget.width, cameraTarget.height);
      if (!reference) reference = pixels;
      let sum = 0, maximum = 0;
      for (let i = 0; i < pixels.length; i++) {
        const difference = Math.abs(pixels[i] - reference[i]);
        sum += difference; maximum = Math.max(maximum, difference);
      }
      rows.push({ option, samples, meanDifference: sum / pixels.length, maximumDifference: maximum });
      hidden.forEach((mesh, i) => { mesh.layers.mask = masks[i]; });
      lights.forEach((light, i) => { light.visible = visibilities[i]; });
    }
    materials.forEach((material, mesh) => { mesh.material = material; });

    // Inspect the authored palette without the gas obscuring the surface. Only preview tint changes here.
    const volumeMask = volume?.mesh.layers.mask;
    if (volume) volume.mesh.layers.mask = 0;
    demo.controls.enabled = false;
    if (paletteOnly) for (let frame = 0; frame < 60; frame++) system.advanceFrames(1, 1 / 60);
    for (const view of system.renderers) if (view.ribbonCount !== undefined) view.mesh.layers.mask = 0;
    if (paletteOnly) scorches.forEach(mesh => { mesh.layers.mask = 0; });
    const previews = [];
    for (const [name, heat] of [['hot', 1], ['cooling', 0.25]]) {
      if (paletteOnly) {
        for (const decal of demo.burns.decals) decal.age = decal.lifetime * (1 - Math.cbrt(heat));
        system.advanceFrames(1, 1 / 60);
      } else {
        for (const decal of demo.burns.decals) {
          decal.color.setRGB(heat, heat, heat);
          decal.batch.update(decal.slot, decal.receiver, decal.color, decal.renderedOpacity);
        }
      }
      for (const decal of demo.burns.decals) {
        decal.batch.update(decal.slot, decal.receiver, decal.color, decal.renderedOpacity);
      }
      await renderer.renderAsync(scene, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(cameraTarget, 0, 0,
        cameraTarget.width, cameraTarget.height);
      const canvas = document.createElement('canvas');
      canvas.width = cameraTarget.width; canvas.height = cameraTarget.height;
      const data = new ImageData(new Uint8ClampedArray(pixels), canvas.width, canvas.height);
      canvas.getContext('2d').putImageData(data, 0, 0);
      let brightest = 0, peak = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4) {
        const luminance = pixels[i] + pixels[i + 1] + pixels[i + 2];
        if (luminance > brightest) { brightest = luminance; peak = Array.from(pixels.slice(i, i + 3)); }
      }
      previews.push({ name, peak, image: canvas.toDataURL('image/png') });
    }
    if (volume) volume.mesh.layers.mask = volumeMask;
    candidates.forEach(material => material.dispose()); timer.dispose();
    return { rows, previews, burns: demo.burns.count, scorches: demo.scorches.count,
      particles: fumes?.liveParticleCount ?? 0,
      activeLights: lights.filter(light => light.visible && light.intensity > 0).length,
      brickCount: demo.gas.brickDiagnostics.resident, width: 2560, height: 1600, errors: window.laser.errors };
  }, { timerURL: `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`,
    paletteOnly: process.env.RZMPS_DECAL_PALETTE_ONLY === '1' });
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const preview of result.previews) {
    await writeFile(`/tmp/heat-laser-burn-${preview.name}.png`, Buffer.from(preview.image.split(',')[1], 'base64'));
  }
  if (process.env.RZMPS_DECAL_PALETTE_ONLY === '1') {
    assert(result.previews[0].peak.every(value => value > 200), 'fresh burns must be white-hot');
    const [r, g, b] = result.previews[1].peak;
    assert(r > g * 1.5 && r > b * 2, 'cooling burns must become orange');
  }
  result.previews = result.previews.map(({ name, peak }) => ({ name, peak }));
  console.log(JSON.stringify({ ...result, rows: result.rows.map(row => ({ ...row, samples: undefined,
    gpu: median(row.samples.map(sample => sample.totalGPUms)) })) }));
  const output = process.env.RZMPS_DECAL_PALETTE_ONLY === '1'
    ? '/tmp/heat-laser-burn-palette.json' : '/tmp/heat-laser-decal-materials.json';
  await writeFile(output, JSON.stringify(result, null, 2));
} finally { await browser?.close(); await server.close(); }
