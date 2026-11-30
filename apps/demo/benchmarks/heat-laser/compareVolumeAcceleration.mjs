import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Internal matched A/B. The legacy traversal/build is a reference, not a public quality setting.
const server = await createServer({ root: path.resolve('apps/demo'),
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen(); await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('test', { protocolTimeout: 240000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openFixture(page,
    `http://127.0.0.1:${server.httpServer.address().port}/tests/fixtures/heatLaser.html`, errors);
  const result = await page.evaluate(async timerURL => {
    const { passTimer } = await import(timerURL);
    const { renderer, system, scene, camera, THREE, tsl, lifecycle } = window.laser;
    const { Break, Fn, If, Loop, float, vec3, vec4, ivec3, int,
      instanceIndex, texture3D, storageTexture, textureStore } = tsl;
    renderer.getRenderTarget().setSize(2560, 1600);
    renderer.setSize(1280, 800); camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
    const demo = system.userData.heatLaser;
    lifecycle.gui({ addFolder() { return this; }, add(object, key) {
      if (key === 'automaticMotion') object[key] = true;
      return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
    } });
    for (let frame = 0; frame < 600; frame++) {
      await new Promise(requestAnimationFrame);
      const time = frame / 60;
      demo.aimAt(new THREE.Vector3(Math.sin(time * 3.25) * 3.5, 2.6 + Math.sin(time * 4.75) * 1.8, -3));
      lifecycle.update(1 / 60);
      system.advanceFrames(1, 1 / 60);
      await renderer.renderAsync(scene, camera);
    }
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const fumes = [...system.subSystems.keys()].find(child => child.name === 'Laser Fire and Smoke');
    const volume = fumes.renderers.find(view => view.lightingGrid);
    const field = volume.layers[0].density, occupancy = field.occupancy;
    const dimensions = occupancy.sourceResolution, coarse = dimensions.clone().divideScalar(8).ceil();
    const legacyTexture = new occupancy.texture.constructor(coarse.x, coarse.y, coarse.z);
    legacyTexture.type = THREE.UnsignedByteType;
    legacyTexture.minFilter = legacyTexture.magFilter = THREE.NearestFilter;
    const legacyOutput = storageTexture(legacyTexture), legacySampler = texture3D(legacyTexture);
    const source = texture3D(field.texture);
    const legacyBuild = Fn(() => {
      const c = ivec3(int(instanceIndex.mod(coarse.x)), int(instanceIndex.div(coarse.x).mod(coarse.y)),
        int(instanceIndex.div(coarse.x * coarse.y)));
      const flag = float(0).toVar();
      Loop(12 ** 3, ({ i }) => {
        const p = c.mul(8).add(ivec3(i.mod(12), i.div(12).mod(12), i.div(144)).sub(2));
        If(p.greaterThanEqual(ivec3(0)).all().and(p.lessThan(ivec3(dimensions)).all()), () => {
          const value = source.sample(vec3(p).add(0.5).div(vec3(dimensions))).level(float(0)).r;
          If(value.greaterThan(0), () => { flag.assign(1); Break(); });
        });
      });
      textureStore(legacyOutput, c, vec4(flag, 0, 0, 1)).toWriteOnly();
    })().compute(coarse.x * coarse.y * coarse.z);
    const sampleOccupancy = occupancy.sample;
    const frozenContext = { decals: demo.burns.count + demo.scorches.count, particles: fumes.liveParticleCount,
      pages: demo.gas.brickDiagnostics.resident, width: 2560, height: 1600,
      simulatedWarmupSeconds: 10, aimAngularSpeeds: [3.25, 4.75] };
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'volume acceleration');
    const rows = [], images = [];
    for (const options of [
      { name: 'legacy', legacy: true, cache: 0 },
      { name: 'cooperative', cache: 0 },
      { name: 'cache32', cache: 32 },
      { name: 'cooperative-middle', cache: 0 },
      { name: 'cache64', cache: 64 },
      { name: 'cooperative-repeat', cache: 0 },
      { name: 'legacy-repeat', legacy: true, cache: 0 },
    ]) {
      occupancy.sample = options.legacy
        ? uv => legacySampler.sample(uv).level(float(0)) : sampleOccupancy;
      volume.densityNoiseCacheResolution = options.cache;
      volume.update([], fumes, 0);
      volume.webgpuMaterial.dispose(); volume.webgpuMaterial = volume.createWebGPUMaterial();
      const samples = [];
      for (let draw = 0; draw < 12; draw++) {
        const timed = draw >= 4 && timer.start();
        // Frozen field/time; occupancy refresh is included, while base-noise tiles initialize only once.
        if (options.legacy) renderer.compute(legacyBuild);
        else { occupancy.version = -1; occupancy.update(renderer, draw); }
        await renderer.renderAsync(scene, camera);
        if (timed) samples.push(await timer.finish());
      }
      const target = renderer.getRenderTarget();
      images.push(await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height));
      rows.push({ ...options, samples });
    }
    const reference = images[0];
    rows.forEach((row, i) => {
      let sum = 0, max = 0, visible = 0;
      for (let j = 0; j < reference.length; j += 4) {
        const lit = reference[j] + reference[j + 1] + reference[j + 2]
          + images[i][j] + images[i][j + 1] + images[i][j + 2] > 0;
        for (let channel = 0; channel < 4; channel++) {
          const difference = Math.abs(reference[j + channel] - images[i][j + channel]);
          sum += difference; max = Math.max(max, difference);
        }
        if (lit) visible += 4;
      }
      row.meanImageDifference = sum / reference.length;
      row.maximumImageDifference = max;
      row.meanVisibleChannelDifference = sum / Math.max(1, visible);
    });
    occupancy.sample = sampleOccupancy;
    volume.densityNoiseCacheResolution = 0;
    volume.update([], fumes, 0);
    volume.webgpuMaterial.dispose(); volume.webgpuMaterial = volume.createWebGPUMaterial();

    // Normal-RAF acceptance keeps elapsed-time stepping and records actual root steps, not estimates.
    const frames = [], gpu = [], pending = [];
    let current;
    const advance = system._advanceSimulationStep.bind(system);
    system._advanceSimulationStep = (...args) => {
      if (current) { current.steps++; current.executedDt += system.deltaTime; }
      return advance(...args);
    };
    system.start(false);
    const started = performance.now();
    let previous = started;
    while (performance.now() - started < 12000) {
      await new Promise(requestAnimationFrame);
      const now = performance.now(), elapsed = now - started;
      lifecycle.update((now - previous) / 1000);
      demo.aimAt(new THREE.Vector3(Math.sin(elapsed / 1000 * 3.25) * 3.5,
        2.6 + Math.sin(elapsed / 1000 * 4.75) * 1.8, -3));
      current = { elapsed, interval: now - previous, steps: 0, executedDt: 0 };
      previous = now;
      const timed = frames.length % 20 === 0 && timer.start();
      system.update();
      current.requestedDt = system.deltaTime;
      current.velocity = demo.gas.pressureStats.maxVelocity;
      await renderer.renderAsync(scene, camera);
      if (timed) pending.push(timer.finish().then(sample => gpu.push({ elapsed, sample })));
      frames.push(current); current = undefined;
    }
    await Promise.all(pending);
    timer.dispose(); legacyBuild.dispose(); legacyTexture.dispose();
    return { rows, frozenContext, acceptance: { frames, gpu },
      decals: demo.burns.count + demo.scorches.count, particles: fumes.liveParticleCount,
      pages: demo.gas.brickDiagnostics.resident, cellWidth: demo.gas.cellSize,
      width: 2560, height: 1600, errors: window.laser.errors };
  }, `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  console.log(JSON.stringify({ ...result, acceptance: {
    frames: result.acceptance.frames.length,
    interval: median(result.acceptance.frames.filter(f => f.elapsed > 2000).map(f => f.interval)),
    steps: median(result.acceptance.frames.filter(f => f.elapsed > 2000).map(f => f.steps)),
  }, rows: result.rows.map(row => ({ ...row,
    samples: undefined, gpu: median(row.samples.map(s => s.totalGPUms)),
    compute: median(row.samples.map(s => s.computeGPUms)), render: median(row.samples.map(s => s.renderGPUms)) })) }));
  await writeFile(process.env.RZMPS_VOLUME_ACCELERATION_TRACE ?? '/tmp/volume-acceleration.json',
    JSON.stringify(result, null, 2));
} finally { await browser?.close(); await server.close(); }
