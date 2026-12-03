import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
import { browserLaunchOptions } from '../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../tests/fluids/openFixture.mjs';

// Internal matched geometry comparison: materials, simulation fields and instance transforms remain identical.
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
  const result = await page.evaluate(async timerURL => {
    const { passTimer } = await import(timerURL);
    const { renderer, system, scene, camera, THREE, lifecycle } = window.laser;
    renderer.getRenderTarget().setSize(2560, 1600);
    renderer.setSize(1280, 800); camera.aspect = 1.6; camera.updateProjectionMatrix();
    const demo = system.userData.heatLaser;
    const views = [demo.burns, demo.scorches], originals = new WeakMap(), creation = [];

    // Recreate only benchmark reference geometry, never retain duplicate projections in library code.
    const methods = views.map(view => view.createGeometry);
    views.forEach((view, i) => {
      view.createGeometry = function (...args) {
        const start = performance.now(), geometry = methods[i].apply(this, args);
        const trimmed = performance.now() - start, trim = this.trimGeometry;
        this.trimGeometry = () => {};
        let reference;
        const baselineStart = performance.now();
        try { reference = methods[i].apply(this, args); }
        finally { this.trimGeometry = trim; }
        creation.push({ trimmed, reference: performance.now() - baselineStart });
        if (geometry && reference) originals.set(geometry, reference);
        else reference?.dispose();
        return geometry;
      };
    });
    lifecycle.gui({ addFolder() { return this; }, add(object, key) {
      if (key === 'automaticMotion') object[key] = true;
      return { onChange(callback) { if (key === 'automaticMotion') callback(); } };
    } });
    const aim = time => demo.aimAt(new THREE.Vector3(
      Math.sin(time * 3.25) * 3.5, 2.6 + Math.sin(time * 4.75) * 1.8, -3));
    for (let frame = 0; frame < 600; frame++) {
      await new Promise(requestAnimationFrame);
      aim(frame / 60); lifecycle.update(1 / 60); system.advanceFrames(1, 1 / 60);
      await renderer.renderAsync(scene, camera);
    }
    views.forEach((view, i) => { view.createGeometry = methods[i]; });
    await renderer.backend.device.queue.onSubmittedWorkDone();
    const marks = views.flatMap(view => view.decals), batches = [...new Set(marks.map(mark => mark.batch))];
    const references = [], matrix = new THREE.Matrix4(), tint = new THREE.Vector4();
    let originalVertices = 0, trimmedVertices = 0, originalArea = 0, trimmedArea = 0;
    const area = geometry => {
      const p = geometry.attributes.position;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      let total = 0;
      for (let i = 0; i < p.count; i += 3) {
        a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
        total += b.sub(a).cross(c.sub(a)).length() / 2;
      }
      return total;
    };
    for (const batch of batches) {
      const selected = marks.filter(mark => mark.batch === batch);
      const vertices = selected.reduce(
        (count, mark) => count + originals.get(mark.geometry).attributes.position.count, 0);
      const mesh = new THREE.BatchedMesh(selected.length, Math.max(vertices, 1), 0, batch.mesh.material);
      mesh.renderOrder = batch.mesh.renderOrder; mesh.frustumCulled = false;
      mesh.receiveShadow = batch.mesh.receiveShadow;
      mesh.userData = { ...batch.mesh.userData };
      batch.mesh.parent.add(mesh);
      for (const mark of selected) {
        const geometry = originals.get(mark.geometry);
        const id = mesh.addInstance(mesh.addGeometry(geometry));
        batch.mesh.getMatrixAt(mark.slot.instance, matrix); mesh.setMatrixAt(id, matrix);
        batch.mesh.getColorAt(mark.slot.instance, tint); mesh.setColorAt(id, tint);
        originalVertices += geometry.attributes.position.count;
        trimmedVertices += mark.geometry.attributes.position.count;
        originalArea += area(geometry); trimmedArea += area(mark.geometry);
      }
      references.push(mesh);
    }
    const timer = passTimer(renderer.backend.device, renderer.backend, () => 'decal footprint');
    const rows = [];
    let referencePixels;
    for (const option of ['reference', 'trimmed', 'reference-repeat', 'trimmed-repeat']) {
      const trimmed = option.startsWith('trimmed');
      batches.forEach(batch => { batch.mesh.layers.mask = trimmed ? 1 : 0; });
      references.forEach(mesh => { mesh.layers.mask = trimmed ? 0 : 1; });
      const samples = [];
      for (let draw = 0; draw < 20; draw++) {
        const timed = draw >= 4 && timer.start();
        await renderer.renderAsync(scene, camera);
        if (timed) samples.push(await timer.finish());
      }
      const target = renderer.getRenderTarget();
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
      referencePixels ??= pixels;
      let sum = 0, maximum = 0;
      for (let i = 0; i < pixels.length; i++) {
        const difference = Math.abs(pixels[i] - referencePixels[i]); sum += difference;
        maximum = Math.max(maximum, difference);
      }
      rows.push({ option, samples, meanDifference: sum / pixels.length, maximumDifference: maximum });
    }
    references.forEach(mesh => { mesh.removeFromParent(); mesh.dispose(); });
    batches.forEach(batch => { batch.mesh.layers.mask = 1; });

    // Isolate batch submission; source-emission work is deliberately excluded from this CPU measurement.
    const updates = [];
    for (const option of ['legacy', 'cached', 'legacy-repeat', 'cached-repeat']) {
      const start = performance.now();
      for (let iteration = 0; iteration < 200; iteration++) {
        if (option.startsWith('cached')) batches.forEach(batch => batch.beginUpdate());
        for (const mark of marks) {
          if (option.startsWith('legacy')) {
            mark.receiver.updateWorldMatrix(true, false); mark.mesh.updateWorldMatrix(true, false);
            mark.mesh.setMatrixAt(mark.slot.instance,
              mark.mesh.matrixWorld.clone().invert().multiply(mark.receiver.matrixWorld));
            mark.mesh.setColorAt(mark.slot.instance,
              new THREE.Vector4(mark.color.r, mark.color.g, mark.color.b, mark.renderedOpacity));
          } else mark.batch.update(mark.slot, mark.receiver, mark.color, mark.renderedOpacity);
        }
        if (option.startsWith('cached')) batches.forEach(batch => batch.endUpdate());
      }
      updates.push({ option, milliseconds: (performance.now() - start) / 200 });
    }
    const frames = [], start = performance.now();
    let previous = start;
    while (performance.now() - start < 8000) {
      await new Promise(requestAnimationFrame);
      const now = performance.now(), dt = (now - previous) / 1000; previous = now;
      aim(10 + (now - start) / 1000); lifecycle.update(dt); system.update(dt);
      await renderer.renderAsync(scene, camera);
      frames.push({ elapsed: now - start, interval: dt * 1000 });
    }
    timer.dispose();
    return { rows, updates, creation, frames, marks: marks.length,
      originalVertices, trimmedVertices, originalArea, trimmedArea, errors: window.laser.errors };
  }, `/@fs${path.resolve('benchmarks/lib/passTimer.js')}`);
  assert.deepEqual(errors, []); assert.deepEqual(result.errors, []);
  assert(result.trimmedArea < result.originalArea, 'fast-sweep fixture must exercise transparent wedges');
  for (const row of result.rows) {
    assert(row.meanDifference < 0.01 && row.maximumDifference <= 8,
      `${row.option}: footprint clipping must preserve visible material coverage`);
  }
  const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  const output = { ...result, rows: result.rows.map(row => ({ ...row, samples: undefined,
    gpu: median(row.samples.map(sample => sample.totalGPUms)) })),
    creation: { trimmed: median(result.creation.map(row => row.trimmed)),
      reference: median(result.creation.map(row => row.reference)) }, frames: undefined,
    acceptanceMedian: median(result.frames.filter(row => row.elapsed > 1000).map(row => row.interval)) };
  console.log(JSON.stringify(output));
  await writeFile('/tmp/heat-laser-decal-footprints.json', JSON.stringify({ ...result, summary: output }, null, 2));
} finally { await browser?.close(); await server.close(); }
