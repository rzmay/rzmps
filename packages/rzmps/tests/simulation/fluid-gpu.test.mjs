/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { float, uniform } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import * as THREE from 'three';
import {
  FLIPSimulation,
  AdvectionMethod,
  FluidBoundsPolicy,
  FluidCollider,
  GasSimulation,
  Module,
  ParticleOctree,
  ParticleSpatialGrid,
  ParticleSystem,
  VolumeRenderer,
  SurfaceRenderer,
  GeometryUpdatePolicy,
  VolumeInterpolation,
  VolumeDensityMapping,
} from '../../build/index.mjs';

// Invalid numeric tuning is normalized before resource creation or uniform updates.
function assertSurfaceTuning(options) {
  const value = new SurfaceRenderer(options);
  assert(value.voxelSize > 0 && Number.isFinite(value.voxelSize));
  assert(value.particleRadius > 0 && Number.isFinite(value.particleRadius));
  assert(value.isoLevel > 0 && Number.isFinite(value.isoLevel));
  assert(value.influenceRadius > 1 && Number.isFinite(value.influenceRadius));
  assert(value.anisotropy >= 0 && value.anisotropy <= 1);
  assert(value.anisotropyMaxStretch >= 1 && value.anisotropyMaxStretch <= 4);
  assert(Number.isInteger(value.anisotropyMinNeighbors) && value.anisotropyMinNeighbors >= 3);
  assert(value.dropletSupportMax > value.dropletSupportMin);
  assert(value.fieldSmoothing >= 0 && value.fieldSmoothing <= 0.5);
  assert(Number.isInteger(value.fieldSmoothingIterations) && value.fieldSmoothingIterations <= 4);
  assert(value.fieldClosing >= 0 && value.fieldClosing <= 1);
  assert(value.flowSmoothing >= 0 && value.flowSmoothing <= 1);
  assert(value.velocityDetailRange.every(Number.isFinite));
  assert(value.velocityDetailRange[1] > value.velocityDetailRange[0]);
  assert(
    Number.isInteger(value.smoothingIterations) && value.smoothingIterations >= 0 && value.smoothingIterations <= 16,
  );
  assert(value.smoothingStrength >= 0 && value.smoothingStrength <= 1);
  assert(!value.bounds.isEmpty());
  value.destroy();
}

function assertVolumeTuning(options) {
  const value = new VolumeRenderer(options);
  assert(value.downsample >= 1 && Number.isFinite(value.downsample));
  assert(value.stepSizeMultiplier > 0 && Number.isFinite(value.stepSizeMultiplier));
  assert(value.maxDensity > value.minDensity);
  assert(Object.values(VolumeInterpolation).includes(value.interpolation));
  assert(value.adaptiveStepThreshold >= 0 && value.adaptiveStepThreshold < 1);
  assert(value.adaptiveStepFactor >= 1 && Number.isFinite(value.adaptiveStepFactor));
  assert(value.transmittanceThreshold >= 0 && value.transmittanceThreshold < 1);
  assert(value.sceneDepthBias >= 0 && Number.isFinite(value.sceneDepthBias));
  assert(value.densityNoiseStrength >= 0 && Number.isFinite(value.densityNoiseStrength));
  assert(value.densityNoiseContrast >= 0 && Number.isFinite(value.densityNoiseContrast));
  assert(value.shadowQuality >= 0 && Number.isFinite(value.shadowQuality));
  value.destroy();
}

const gas = new GasSimulation({
  spatialGridOptions: { brickSubdivisions: 2, cellSubdivisions: 3 },
});
const surfaceMaterial = new THREE.MeshStandardMaterial({ color: 'white', vertexColors: false });
const surface = new SurfaceRenderer({ material: surfaceMaterial });
assert(surface instanceof SurfaceRenderer);
assert.equal(surface.supportsGPUInput, true);
assert.equal(surface.voxelSize, 0.0625);
assert.equal(surface.particleColors, true);
assert.equal(surface.smoothingIterations, 3);
assert.equal(surface.smoothingStrength, 1);
assert.equal(surface.particleRadius, 1.55);
assert.equal(surface.influenceRadius, 2.2);
assert.equal(surface.anisotropy, 0);
assert.equal(surface.fieldSmoothingIterations, 1);
for (const options of [
  { influenceRadius: 1 },
  { anisotropy: NaN },
  { anisotropyMaxStretch: 5 },
  { anisotropyMinNeighbors: 2 },
  { dropletSupportMin: 3, dropletSupportMax: 3 },
]) {
  assertSurfaceTuning(options);
}
for (const options of [
  { fieldSmoothingIterations: 1.2 },
  { fieldSmoothing: 0.6 },
  { fieldClosing: -1 },
  { flowSmoothing: 2 },
])
  assertSurfaceTuning(options);
assertSurfaceTuning({ velocityDetailRange: [3, 1] });
assert.notEqual(surface.material, surfaceMaterial);
assert.equal(surface.material.vertexColors, true);
assert.equal(surfaceMaterial.vertexColors, false, 'surface rendering must not mutate a shared input material');
assert.doesNotThrow(() => surface.update([], { quality: 1 }));
assert.throws(() => surface.update([{ alive: true }], { quality: 1 }), /native WebGPU/);
for (const options of [
  { voxelSize: 0 },
  { particleRadius: Infinity },
  { isoLevel: 0 },
  { maxActiveBricks: 0 },
  { maxTriangles: 1 },
  { bounds: new THREE.Box3() },
]) {
  assertSurfaceTuning(options);
}
let sourceDisposed = false;
for (const options of [
  { smoothingIterations: -1 },
  { smoothingIterations: 17 },
  { smoothingIterations: 1.5 },
  { smoothingStrength: -0.1 },
  { smoothingStrength: 1.1 },
  { smoothingStrength: NaN },
]) {
  assertSurfaceTuning(options);
}
surfaceMaterial.addEventListener('dispose', () => {
  sourceDisposed = true;
});
surface.destroy();
assert.equal(sourceDisposed, false);
surfaceMaterial.dispose();
const customMaterial = new MeshPhysicalNodeMaterial();
customMaterial.fragmentNode = uniform(new THREE.Vector4(0.2, 0.4, 0.8, 1));
const customSurface = new SurfaceRenderer({ material: customMaterial });
assert.equal(
  customSurface.material.fragmentNode,
  customMaterial.fragmentNode,
  'custom shading graphs must not be wrapped or replaced for vertex colors',
);
customSurface.particleColors = false;
customSurface.material = customMaterial;
assert.equal(customSurface.material.vertexColors, false);
assert.equal(customSurface.material.fragmentNode, customMaterial.fragmentNode);
customSurface.destroy();
customMaterial.dispose();
const flip = new FLIPSimulation({
  spatialGridOptions: { brickSubdivisions: 2, cellSubdivisions: 4 },
});
const spray = FLIPSimulation.SprayCondition();
assert.equal(typeof spray, 'function');
assert.equal(spray.spatialGridOptions.maxQuerySteps, 0);
assert.equal(FLIPSimulation.SprayCondition({ maximumNeighbors: null }).spatialGridOptions, undefined);
// Out-of-range spray thresholds are clamped or replaced by defaults rather than rejected.
for (const options of [
  { minimumSpeed: -1 },
  { minimumAge: -1 },
  { neighborRadius: 0 },
  { maximumNeighbors: -1 },
  { maximumNeighbors: 1.5 },
  { minimumSpeed: Infinity },
]) {
  assert.equal(typeof FLIPSimulation.SprayCondition(options), 'function');
}
const predicateParent = new ParticleSystem({ emitters: [], renderers: [] });
const predicateChild = new ParticleSystem({ emitters: [], renderers: [] });
predicateParent.addSubSystem(predicateChild, { shouldEmit: () => true });
assert.equal(predicateParent.getGPUEmissionSupport().supported, false);
predicateParent.subSystems.get(predicateChild).shouldEmitGPU = spray;
assert.equal(predicateParent.getGPUEmissionSupport().supported, true);
predicateParent.destroy();
const boundedFlip = new FLIPSimulation({
  bounds: new THREE.Box3(new THREE.Vector3(-32, -32, -32), new THREE.Vector3(32, 32, 32)),
  spatialGridOptions: { maxBounds: 20, autoExpand: true },
});
assert.deepEqual(boundedFlip.bounds.min.toArray(), [-8, -8, -8]);
assert.deepEqual(boundedFlip.bounds.max.toArray(), [8, 8, 8]);
assert.equal(boundedFlip.spatialGridOptions.autoExpand, false);
assert.equal(flip.spatialGridOptions.maxBounds, undefined);
assert.equal(gas.turbulenceNoiseStrength, 0);
// A zero cap expands to a single brick rather than rejecting the simulation.
const zeroCapped = new FLIPSimulation({ spatialGridOptions: { maxBounds: 0 } });
assert(zeroCapped.bounds.getSize(new THREE.Vector3()).toArray().every(side => side > 0));
boundedFlip.cleanup();
const shrinkingGas = new GasSimulation({
  spatialGridOptions: { shrinkDelay: 180 },
});
assert.equal(gas.supportsGPU, true);
assert.equal(flip.supportsGPU, true);
assert.equal(gas.resolution, 32);
assert.equal(gas.maxActiveBricks, Number.MAX_SAFE_INTEGER);
assert.equal(gas.volumeGrid.capacity, 1, 'prepare derives the reserve from physical source and receiver support');
assert.equal(flip.resolution, 64);
assert.equal(gas.autoBounds, true);
assert.equal(gas.automaticPadding, true);
assert.equal(flip.automaticPadding, true);
assert.equal(flip.collisionIterations, 2);
assert.equal(flip.particleSeparation, 0.05);
assert.equal(flip.particleSpacing, 1);
flip.particleSeparation = 2;
flip.particleSpacing = -1;
assert.equal(flip.particleSeparation, 1);
assert.equal(flip.particleSpacing, 0);
assert.equal(gas.showGridHelper, false);
assert.equal(gas.bounds.getSize(new THREE.Vector3()).x, 2);
assert.ok(gas.density.texture.isStorageTexture);
assert.ok(gas.colorField.texture.isStorageTexture);
assert.equal(gas.density.data, undefined);
assert.equal(gas.scalarDiffusion, 0);
assert.equal(gas.advectionMethod, 'SemiLagrangian');
assert.equal(gas.boundsPolicy, FluidBoundsPolicy.Ballistic);
assert.equal(flip.boundsPolicy, FluidBoundsPolicy.Ballistic);
assert.deepEqual(Object.values(FluidBoundsPolicy), ['Ballistic', 'Kill', 'Contain']);
const containedGas = new GasSimulation({ boundsPolicy: 'Contain', spatialGridOptions: { maxBounds: 16 } });
assert.deepEqual(
  containedGas.closedMaxNode.value.toArray(),
  [0, 0, 0],
  'adaptive grid edges below the cap remain open',
);
containedGas.cleanup();
assert.equal(new GasSimulation({ boundsPolicy: 'Open' }).boundsPolicy, FluidBoundsPolicy.Ballistic);
assert.equal(AdvectionMethod.SemiLagrangian, 'SemiLagrangian');
assert.equal(AdvectionMethod.MacCormack, 'MacCormack');
const higherOrderGas = new GasSimulation({ advectionMethod: AdvectionMethod.MacCormack });
assert.equal(higherOrderGas.advectionMethod, 'MacCormack');
higherOrderGas.cleanup();
assert.equal(gas.densityDissipation, 0.6);
assert.equal(gas.densityCutoff, 0.01);
assert.equal('temperatureColor' in gas, false, 'temperature appearance belongs to VolumeRenderer');
assert.equal(gas.temperatureOverLifetime, 1);
assert.equal('maxSplatRadius' in gas, false);
assert.deepEqual(gas.requireSpatialEffects, [FluidCollider]);
assert.equal(gas.supportSpatialEffects, false);
assert.equal(gas.supportForceFields, false);
assert.deepEqual(flip.requireSpatialEffects, [FluidCollider]);
const fluidCollider = FluidCollider.Box({}, 2, 3, 4);
assert.ok(fluidCollider.geometry instanceof THREE.BoxGeometry);
assert.equal(fluidCollider.feather, 0);
assert.equal(fluidCollider.automaticFeather, false);
assert.equal(fluidCollider.gridOccupancy, true);
assert.equal(fluidCollider.particleCollision, true);
assert.equal(fluidCollider.surfaceThickness, 0);
assert.ok(fluidCollider.getCollisionObject() instanceof THREE.Mesh);
const policyFlip = new FLIPSimulation();
const policyColliders = Object.values(GeometryUpdatePolicy).map(updatePolicy =>
  FluidCollider.Box({ updatePolicy }, 1, 1, 1),
);
policyFlip.spatialEffects = policyColliders;
assert.deepEqual(
  policyColliders.map(collider => collider.canCacheGridOccupancy),
  policyColliders.map(collider =>
    [GeometryUpdatePolicy.Static, GeometryUpdatePolicy.TransformDynamic].includes(collider.updatePolicy),
  ),
);
const customOccupancy = FluidCollider.Box(
  { updatePolicy: GeometryUpdatePolicy.Static, testGPU: () => float(1) },
  1,
  1,
  1,
);
assert.equal(customOccupancy.canCacheGridOccupancy, false);
customOccupancy.geometry.dispose();
policyFlip.updateParticleCollisionBackend();
assert.equal(policyFlip.particleCollisionBackend.staticObjects.length, 1);
assert.equal(policyFlip.particleCollisionBackend.dynamicObjects.length, 1);
assert.equal(policyFlip.particleCollisionBackend.geometryDynamicObjects.length, 2);
assert.deepEqual(
  policyFlip.particleCollisionBackend.dynamicObjects,
  policyColliders
    .filter(c => c.updatePolicy === GeometryUpdatePolicy.TransformDynamic)
    .map(c => c.getCollisionObject()),
);
policyFlip.cleanup();
policyColliders.forEach(collider => collider.geometry.dispose());
const occupancyOnlyCollider = FluidCollider.Box({ particleCollision: false }, 1, 1, 1);
assert.equal(occupancyOnlyCollider.gridOccupancy, true);
assert.equal(occupancyOnlyCollider.particleCollision, false);
occupancyOnlyCollider.surfaceThickness = 0.125;
assert.equal(occupancyOnlyCollider.surfaceThickness, 0.125);
const clampedGas = new GasSimulation({
  densityDissipation: -1,
  temperatureDissipation: -1,
  colorDissipation: -1,
  velocityDissipation: -1,
  scalarDiffusion: -1,
});
assert.equal(clampedGas.densityDissipation, 0);
assert.equal(clampedGas.temperatureDissipation, 0);
assert.equal(clampedGas.colorDissipation, 0);
assert.equal(clampedGas.velocityDissipation, 0);
assert.equal(clampedGas.scalarDiffusion, 0);

const system = new ParticleSystem({ modules: [gas], renderers: [] });
assert.throws(() => gas.prepare({ system, deltaTime: 0 }), /require GPU particle processing/);
const grid = gas.getParticleSpatialGrid(system);
const initialVelocityStorage = gas.velocityCurrentAttribute;
const initialDensityTexture = gas.getVolumeField().texture;
gas.ensureGridResolution({ compute() {} }, grid);
assert.equal(gas.velocityCurrentAttribute, initialVelocityStorage, 'first update keeps initialized sparse storage');
assert.equal(gas.getVolumeField().texture, initialDensityTexture, 'first update keeps the renderer field binding');
assert.equal(grid.cellsPerAxis, gas.resolution);
assert.equal(grid.powerOfTwoBounds, true);
assert.equal(grid.cubicBounds, false);
assert.equal(grid.autoExpand, false);
assert.equal(shrinkingGas.getParticleSpatialGrid(system).shrinkDelay, 180);
assert.ok(grid.bounds.equals(gas.bounds));

const volumeRenderer = new VolumeRenderer();
assert.equal(volumeRenderer.supportsGPUInput, true, 'volume fields must use the renderer GPU-input hook');
assert.equal(
  volumeRenderer.webglMaterial.vertexShader,
  readFileSync(new URL('../../src/rendering/shaders/Volume.vert', import.meta.url), 'utf8'),
);
assert.ok(!volumeRenderer.webglMaterial.fragmentShader.includes('/* VOLUME_FIELDS */'));
assert.equal(volumeRenderer.generateChildren, true);
volumeRenderer.setup(system);
assert.equal(volumeRenderer.webglMaterial.side, THREE.FrontSide);
assert.equal(volumeRenderer.webgpuMaterial.side, THREE.FrontSide);
assert.equal(volumeRenderer.renderOrder, 100);
assert.equal(volumeRenderer.webglMaterial.depthTest, true);
for (const parameter of ['Temperature', 'Density', 'Speed', 'Vorticity']) {
  assert.equal(volumeRenderer[`colorBy${parameter}`], null);
  if (parameter !== 'Density') assert.equal(volumeRenderer[`opacityBy${parameter}`], null);
}
assert.equal(volumeRenderer.webgpuMaterial.depthTest, true);
assert.ok(
  volumeRenderer.webgpuMaterial.depthNode,
  'volume proxy depth must not reject against transparent depth writers',
);
assert.ok(volumeRenderer.webgpuMaterial.fragmentNode, 'volume color and alpha come directly from the ray march');
assert.equal(
  volumeRenderer.mesh.material,
  volumeRenderer.webgpuMaterial,
  'GPU fields select a compatible first-frame material',
);
volumeRenderer.destroy();

assertVolumeTuning({ downsample: 0 });
assertVolumeTuning({ stepSizeMultiplier: 0 });
assertVolumeTuning({ minDensity: 1, maxDensity: 0 });
assertVolumeTuning({ interpolation: 'invalid' });
assert.equal(volumeRenderer.adaptiveStepping, false);
assert.equal(volumeRenderer.densityNoiseContrast, 1);
assert.equal(volumeRenderer.sceneDepthClipping, true);
assert.equal(volumeRenderer.adaptiveStepFactor, 4);
assert.equal(volumeRenderer.transmittanceThreshold, 0.01);
for (const options of [
  { adaptiveStepThreshold: 1 },
  { adaptiveStepThreshold: -0.1 },
  { adaptiveStepFactor: 0.5 },
  { adaptiveStepFactor: Infinity },
  { transmittanceThreshold: 1 },
  { transmittanceThreshold: NaN },
  { sceneDepthBias: -1 },
])
  assertVolumeTuning(options);
for (const options of [
  { densityNoiseStrength: -1 },
  { densityNoiseStrength: Infinity },
  { densityNoiseContrast: -1 },
  { densityNoiseContrast: NaN },
])
  assertVolumeTuning(options);
const strongMask = new VolumeRenderer({ densityNoiseStrength: 2, densityNoiseContrast: 1.5 });
assert.equal(strongMask.densityNoiseStrength, 2);
assert.equal(strongMask.densityNoiseContrast, 1.5);
strongMask.destroy();
const copies = new VolumeRenderer({ children: { count: 2, radius: 0.2, scale: 0.8, alpha: 0.5 } });
copies.setup(system);
assert.equal(copies.layers.length, 1);
assert.equal(copies.layers[0].children.length, 3);
assert.equal(copies.renderedChildCount, 2);
assert.equal(copies.layers[0].children[1].alpha.value, 0.5);
assert.equal(copies.layers[0].children[1].scale.value, 0.8);
assert.equal(copies.bindings.size, 2, 'children reuse density and color bindings');
const offsets = copies.layers[0].children.map(child => child.offset.value.toArray());
copies.update([], system);
assert.deepEqual(
  copies.layers[0].children.map(child => child.offset.value.toArray()),
  offsets,
);
copies._gpuChildren.prepare = () => {
  throw new Error('Field children must not generate particle buffers');
};
copies.updateGPU({}, system);
copies.generateChildren = false;
copies.update([], system);
assert.equal(copies.layers.length, 1);
assert.equal(copies.renderedChildCount, 0);
copies.interpolation = VolumeInterpolation.Cubic;
copies.densityMapping = VolumeDensityMapping.Curve;
copies.densityCurve = t => t * t;
copies.update([], system);
assert.ok(copies.curveTexture.version > 0);
const materialBeforeBudgetChange = copies.webgpuMaterial;
copies.steps = 256;
copies.update([], system);
assert.equal(copies.webgpuMaterial, materialBeforeBudgetChange, 'ray budget edits reuse the material');
assert.equal(copies.gpuSteps.value, 256);
copies.steps = 900;
copies.update([], system);
assert.equal(copies.gpuSteps.value, 512, 'the uniform budget respects the documented ceiling');
copies.destroy();
const uniformCount = uniform(1);
const constantChildren = new VolumeRenderer({
  children: { count: uniformCount, radius: 0, scale: float(0.8), alpha: float(0.5) },
});
constantChildren.setup(system);
assert.equal(constantChildren.layers.length, 1);
assert.equal(constantChildren.layers[0].children.length, 2);
assert.ok(Math.abs(constantChildren.layers[0].children[1].scale.value - 0.8) < 1e-6);
assert.equal(constantChildren.layers[0].children[1].alpha.value, 0.5);
uniformCount.value = 2;
constantChildren.update([], system);
assert.equal(constantChildren.layers.length, 1);
assert.equal(constantChildren.layers[0].children.length, 3);
constantChildren.destroy();

// Discovery includes dependents, deduplicates shared instances, and does not rely on GasSimulation.
class CustomVolume extends Module {
  constructor(field, color) {
    super(() => {});
    this.field = field;
    this.color = color;
  }
  getVolumeField() {
    return this.field;
  }
  getVolumeColorField() {
    return this.color;
  }
}
class DerivedVolume extends CustomVolume {}
const custom = new CustomVolume(gas.density, gas.colorField);
const dependent = new DerivedVolume(gas.density);
custom.dependents.push(dependent);
const lookup = new ParticleSystem({ emitters: [], renderers: [], modules: [custom, dependent] });
assert.deepEqual(lookup.getModules(CustomVolume), [dependent, custom]);
assert.deepEqual(lookup.getModules(DerivedVolume), [dependent]);
assert.deepEqual(lookup.getModules(['getVolumeField']), [dependent, custom]);
assert.deepEqual(lookup.getModules(['getVolumeField', 'missing']), []);
assert.deepEqual(lookup.getModules([]), [dependent, custom]);
const capability = Symbol('capability');
custom[capability] = true;
assert.deepEqual(lookup.getModules([capability]), [custom]);
assert.deepEqual(lookup.getModules(GasSimulation), []);
assert.deepEqual(system.getModules(['getVolumeField']), [gas]);
const customRenderer = new VolumeRenderer();
assert.deepEqual(customRenderer.resolveFields(lookup), [
  { field: gas.density, colorField: undefined },
  { field: gas.density, colorField: gas.colorField },
]);
custom.tags = ['smoke'];
dependent.tags = ['fire'];
assert.deepEqual(lookup.getModules(CustomVolume, ['smoke']), [custom]);
assert.deepEqual(lookup.getModules(['getVolumeField'], ['fire']), [dependent]);
assert.deepEqual(lookup.getModules(['getVolumeField'], null), [dependent, custom]);
assert.deepEqual(lookup.getModules(['getVolumeField'], []), []);
dependent.tags = null;
assert.deepEqual(lookup.getModules(CustomVolume, ['smoke']), [dependent, custom]);
dependent.tags = undefined;
assert.deepEqual(lookup.getModules(CustomVolume, ['smoke']), [dependent, custom]);
customRenderer.tags = ['fire'];
assert.deepEqual(customRenderer.resolveFields(lookup), [{ field: gas.density, colorField: undefined }]);
customRenderer.tags = undefined;
lookup.modules.reverse();
lookup.removeModule(dependent);
custom.dependents.length = 0;
assert.deepEqual(lookup.getModules(['getVolumeField']), [custom], 'queries reflect runtime composition');
assert.equal(customRenderer.resolveFields(lookup)[0].colorField, gas.colorField);
customRenderer.field = () => undefined;
assert.deepEqual(customRenderer.resolveFields(lookup), [], 'explicit callbacks retain control over visibility');
customRenderer.field = gas.colorField;
customRenderer.colorField = gas.density;
assert.deepEqual(customRenderer.resolveFields(lookup), [{ field: gas.colorField, colorField: gas.density }]);
customRenderer.destroy();
lookup.destroy();
fluidCollider.geometry.dispose();
occupancyOnlyCollider.geometry.dispose();

assert.equal(typeof ParticleOctree.prototype.getGridCell, 'undefined');
const cubic = ParticleSpatialGrid.normalizeBounds(
  new THREE.Box3(new THREE.Vector3(-1, -2, -3), new THREE.Vector3(1, 2, 3)),
  true,
  true,
);
const size = cubic.getSize(new THREE.Vector3());
assert.equal(size.x, size.y);
assert.equal(size.y, size.z);

gas.cleanup();
clampedGas.cleanup();
shrinkingGas.cleanup();
flip.cleanup();

// A readback from a previous lifecycle cannot queue a domain change after cleanup.
const staleFlip = new FLIPSimulation();
const staleSystem = new ParticleSystem({ modules: [staleFlip], emitters: [], renderers: [] });
const staleGrid = staleFlip.getParticleSpatialGrid(staleSystem);
let resolveMetrics;
staleGrid.readParticleBounds = () =>
  new Promise(resolve => {
    resolveMetrics = resolve;
  });
staleFlip.lastBoundsRead = -Infinity;
const originalBounds = staleFlip.bounds.clone();
staleFlip.executionContext = { system: staleSystem };
staleFlip.refreshBounds(staleGrid, {});
staleFlip.cleanup();
resolveMetrics(originalBounds);
await new Promise(setImmediate);
assert.ok(staleFlip.bounds.equals(originalBounds));
assert.equal(staleFlip.pendingBounds, undefined);
staleSystem.destroy();
console.log('fluid-gpu tests passed');

// Built-in appearance survives renderer ownership/cloning without sharing mutable curves.
{
  const { LiquidMaterial, SurfaceRenderer } = await import('../../build/index.mjs');
  assert.equal(SurfaceRenderer.LiquidMaterial, LiquidMaterial);
  const original = new LiquidMaterial({ flow: { roughness: [0.02, 0.7] } });
  const surface = new SurfaceRenderer({ material: original });
  assert(surface.material instanceof LiquidMaterial);
  assert.notEqual(surface.material.flow.roughness, original.flow.roughness);
  const callback = surface.material.compositeGPU;
  surface.material.setFlow({ roughness: t => 0.02 + 0.7 * t });
  assert.notEqual(surface.material.compositeGPU, callback);
  assert.deepEqual(original.flow.roughness, [0.02, 0.7]);
  const automatic = new SurfaceRenderer();
  assert(automatic.material instanceof LiquidMaterial);
  // An empty activity range keeps its start and regains the default width.
  automatic.material.setFlow({ velocityRange: [1, 1] });
  assert.deepEqual(automatic.material.flow.velocityRange, [1, 2]);
  surface.destroy();
  automatic.destroy();
  original.dispose();
}

{
  const volume = new VolumeRenderer();
  assert.equal(volume.samplesPerVoxel, 1);
  assert.equal(volume.jitterStrength, 1);
  assert.equal(volume.jitterSeed, 0);
  assert.equal(volume.anisotropy, 0);
  assert.equal(volume.shadowQuality, 0);
  volume.stepSizeMultiplier = 0.25;
  assert.equal(volume.samplesPerVoxel, 4);
  volume.jitter = false;
  assert.equal(volume.jitterStrength, 0);
  assert.equal(new VolumeRenderer({ jitterStrength: 2, anisotropy: -2 }).anisotropy, -0.9);
  assertVolumeTuning({ samplesPerVoxel: NaN });
  assertVolumeTuning({ shadowQuality: -1 });
}

// State modifiers retain independent physical ranges; forecasts now evaluate actual boundary-cell state.
{
  const gas = new GasSimulation({ densityDissipation: 0.6 });
  assert.deepEqual(gas.temperatureRange, [0, 1]);
  assert.deepEqual(gas.densityRange, [0, 1]);
  assert.equal(gas.densityDissipationByTemperature, undefined);
  gas.densityDissipationByTemperature = [0.25, 3];
  gas.densityDissipationByDensity = t => 1 + t;
  assert.deepEqual(new GasSimulation({ temperatureRange: [1, 1] }).temperatureRange, [1, 2]);
  assert.deepEqual(new GasSimulation({ densityRange: [0, Infinity] }).densityRange, [0, 1]);
  gas.cleanup();
}
