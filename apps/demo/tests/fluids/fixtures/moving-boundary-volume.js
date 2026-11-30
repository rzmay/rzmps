import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { Fn, instanceIndex, uintBitsToFloat, uniform, vec3, vec4 } from 'three/tsl';
import { FluidCollider, GasSimulation, ParticleSystem } from '@rzmps/rzmps';

const renderer = new WebGPURenderer();
await renderer.init();
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
const gas = new GasSimulation({
  bounds: new THREE.Box3(new THREE.Vector3(-2, -2, -2), new THREE.Vector3(2, 2, 2)),
  automaticPadding: false, adaptiveTimestep: false, initialBrickCapacity: 8, maxBrickCapacity: 8,
  spatialGridOptions: { brickSubdivisions: 1, cellSubdivisions: 3, autoVolumeQuality: false, volumeQuality: 4 },
  pressureIterations: 120, maxVelocity: 100, pressureSolver: 'Iterative',
  sourceStrength: 0, scalarDiffusion: 0, buoyancy: 0, weight: 0,
  densityDissipation: 0, colorDissipation: 0, temperatureDissipation: 0, velocityDissipation: 0,
  turbulenceNoiseStrength: 0, vorticityStrength: 0, externalForce: new THREE.Vector3(),
});
const collider = FluidCollider.Box({ bakedFieldResolution: 32, surfaceThickness: 0.02 }, 1, 1, 1);
const system = new ParticleSystem({
  gpuProcessing: true, maxParticles: 1, emitters: [], modules: [gas], renderers: [],
});
scene.add(system, collider);
gas.explicitSpatialEffects = [collider];
await renderer.renderAsync(scene, camera);
system.advanceFrames(1, 1 / 60);
const context = { system, deltaTimeNode: uniform(0.05) };
const read = async field => new Float32Array(await renderer.getArrayBufferAsync(field.value));
const fence = () => renderer.backend.device.queue.onSubmittedWorkDone();
const prepare = () => gas.prepare(gas.beginExecution(system, 0.05));
const classify = () => { prepare(); scene.updateMatrixWorld(true); gas.computeSolidField(context, renderer); };
const reset = async x => {
  collider.position.x = x;
  gas.resetGridNodes();
  gas.boundaryMotion.clear();
  renderer.compute(Fn(() => {
    gas.volumeGrid.pages.element(instanceIndex).assign(instanceIndex.add(1));
    gas.volumeGrid.slots.element(instanceIndex).assign(instanceIndex.add(1));
  })().compute(8));
  gas.volumeGrid.updateDispatch(renderer);
  classify();
  renderer.compute(gas.computeCells(index => {
    const fluid = gas.faceOpenness.element(index).w;
    gas.densityCurrent.element(index).assign(vec4(fluid, fluid.mul(2), 0, 0));
    gas.colorCurrent.element(index).assign(vec4(vec3(0.2, 0.4, 0.8).mul(fluid), 0));
    gas.velocityCurrent.element(index).assign(vec4(0));
    gas.velocityNext.element(index).assign(vec4(0));
    gas.pressureCurrent.element(index).assign(0);
  }));
  gas.getPressureProjection().invalidate();
  await fence();
};
const moments = async () => {
  const density = await read(gas.densityCurrent), color = await read(gas.colorCurrent);
  let mass = 0, heat = 0, colorError = 0;
  for (let i = 0; i < density.length; i += 4) {
    mass += density[i]; heat += density[i + 1];
    for (let channel = 0; channel < 3; channel++) {
      colorError = Math.max(colorError, Math.abs(color[i + channel] - density[i] * [0.2, 0.4, 0.8][channel]));
    }
  }
  return { mass, heat, colorError };
};
const project = async () => {
  gas.prepareBoundaryVolumeSource(renderer);
  const boundary = new Float32Array(await renderer.getArrayBufferAsync(gas.boundaryAttribute));
  const rate = boundary.slice(gas.cellCount * 4);
  const projection = gas.getPressureProjection();
  projection.initialize(renderer, gas.velocityCurrent);
  gas.solveProjection(renderer, gas.velocityCurrent, gas.velocityNext);
  projection.measure(renderer, gas.velocityNext, false);
  const metrics = new Float32Array(await renderer.getArrayBufferAsync(projection.reduction.attribute));
  const velocity = await read(gas.velocityNext), pressure = await read(gas.pressureCurrent);
  return { rate, velocity, pressure, metrics: [...metrics] };
};
window.runMovingBoundaryVolume = async () => {
  const translations = [];
  for (const direction of [1, -1]) {
    await reset(direction * 0.0625);
    const before = await moments();
    collider.position.x += direction * 0.125;
    classify();
    gas.initializeMovingBoundaryState(renderer);
    const after = await moments(), result = await project();
    let ahead = 0, behind = 0, aheadCount = 0, behindCount = 0, volumeRate = 0;
    renderer.compute(gas.computeCells(index => {
      gas.velocityCurrent.element(index).assign(gas.velocityNext.element(index));
    }));
    const sample = gas.computeCells(index => {
      const p = gas.cellCenter(gas.cellCoordinate(index));
      gas.velocityNext.element(index).assign(vec4(p, 0));
    });
    renderer.compute(sample);
    const coordinates = await read(gas.velocityNext);
    for (let i = 0; i < result.velocity.length; i += 4) {
      const x = coordinates[i], y = coordinates[i + 1], z = coordinates[i + 2];
      volumeRate += result.rate[i + 3];
      if (Math.abs(y) > 0.5 || Math.abs(z) > 0.5) continue;
      const relative = (x - collider.position.x) * direction;
      if (relative > 0.5 && relative < 1) { ahead += result.velocity[i] * direction; aheadCount++; }
      if (relative < -0.5 && relative > -1) { behind += result.velocity[i] * direction; behindCount++; }
    }
    let stationaryRate = 0;
    for (let step = 0; step < 12; step++) {
      classify();
      const stationary = await project();
      stationaryRate = Math.max(stationaryRate, ...stationary.rate.filter((_, i) => i % 4 === 3).map(Math.abs));
      renderer.compute(gas.computeCells(index => {
        gas.velocityCurrent.element(index).assign(gas.velocityNext.element(index));
      }));
    }
    const settledPressure = await read(gas.pressureCurrent);
    translations.push({ direction, before, after, ahead: ahead / aheadCount, behind: behind / behindCount,
      volumeRate, stationaryRate, metrics: result.metrics,
      pressurePeak: Math.max(...result.pressure.map(Math.abs)),
      settledPressure: Math.max(...settledPressure.map(Math.abs)),
      nonFinite: [...result.velocity, ...result.pressure].filter(value => !Number.isFinite(value)).length });
  }

  // Fractional source pairs isolate linearity, sign and zero-motion behavior from geometry quadrature.
  const partial = [];
  for (const delta of [-0.125, -0.0625, 0, 0.0625, 0.125]) {
    await reset(0);
    gas.boundaryHistoryEnabled.value = 1;
    renderer.compute(gas.computeCells(index => {
      const c = gas.cellCoordinate(index), selected = c.x.equal(8).and(c.y.equal(8)).and(c.z.equal(8));
      gas.faceOpenness.element(index).assign(vec4(1, 1, 1, selected.select(0.5 + delta, 1)));
      gas.solidVelocity.element(index).assign(vec4(0, 0, 0, selected.select(0.5, 1)));
      gas.velocityCurrent.element(index).assign(vec4(0));
      gas.pressureCurrent.element(index).assign(0);
    }));
    gas.getPressureProjection().invalidate();
    const result = await project();
    partial.push({ delta, maxSpeed: Math.max(...result.velocity.filter((_, i) => i % 4 === 0).map(Math.abs)),
      signedPressure: result.pressure.reduce((sum, value) => sum + value, 0) });
  }
  // Old solid storage must not become visible again when a wall uncovers it.
  await reset(0.0625);
  const invalidBits = uniform(0x7fc00000, 'uint');
  renderer.compute(gas.computeCells(index => {
    const solid = gas.faceOpenness.element(index).w.lessThanEqual(0);
    const invalid = vec4(uintBitsToFloat(invalidBits));
    gas.densityCurrent.element(index).assign(solid.select(invalid, gas.densityCurrent.element(index)));
    gas.colorCurrent.element(index).assign(solid.select(invalid, gas.colorCurrent.element(index)));
    gas.velocityCurrent.element(index).assign(solid.select(invalid, gas.velocityCurrent.element(index)));
  }));
  collider.position.x += 0.125;
  classify();
  gas.initializeMovingBoundaryState(renderer);
  const uncoveredFinite = (await Promise.all([gas.densityCurrent, gas.colorCurrent, gas.velocityCurrent].map(read)))
    .every(values => values.every(Number.isFinite));
  return { translations, partial, uncoveredFinite };
};
window.ready = true;
