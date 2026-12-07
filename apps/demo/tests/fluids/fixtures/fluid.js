export { textureStore } from 'three/tsl';
import * as THREE from 'three';
import { WebGPURenderer, StorageBufferAttribute, Node } from 'three/webgpu';
import { Fn, If, float, instanceIndex, storage, uint, vec3, vec4, ivec4 } from 'three/tsl';
import { examples } from '../../../../../examples/index.js';
import createScene from '../../../../../examples/scenes/fluidTeapot.js';
import createCheckerboard from '../../../../../examples/scenes/checkerboard.js';
import createMovingColliders from '../../../../../examples/scenes/movingColliders.js';
import createWind from '../../../../../examples/scenes/wind.js';
import createLightProbes from '../../../../../examples/scenes/lightProbes.js';
import { Benchmarks, FluidCollider, GasSimulation } from '@rzmps/rzmps';
import { attributeFluidMemory } from '../../../benchmarks/fluids/fluidMemoryAttribution.utils.js';
import { trackGPUResources } from '../../../../../benchmarks/lib/gpuResourceTracking.utils.js';
import traceComputeBuilds from '../../../benchmarks/fluids/traceComputeBuilds.js';

Node.captureStackTrace = new URLSearchParams(location.search).has('nodeTrace');
const startupStart = performance.now();
const renderer = new WebGPURenderer({
  antialias: new URLSearchParams(location.search).has('antialias'),
  trackTimestamp: new URLSearchParams(location.search).has('profile'),
});
renderer.setSize(800, 600);
document.body.append(renderer.domElement);
await renderer.init();
// Opt-in native allocation tracking begins before scene, fluid, surface or secondary preparation.
const resourceTracking = new URLSearchParams(location.search).has('reliability')
  ? trackGPUResources(renderer.backend.device, () => ({ frame: window.liquidReliabilityFrame ?? -1,
    stage: window.liquidReliabilityState?.stage ?? 'preparation' }), { backend: renderer.backend }) : undefined;
const rendererInitMs = performance.now() - startupStart;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.01, 200);
camera.position.set(5, 4, 6);
camera.lookAt(0, 0.6, 0);
const example = new URLSearchParams(location.search).get('example') ?? 'flipFluid';
const gasScene = new URLSearchParams(location.search).get('scene') === 'movingColliders';
const sceneFactory = example === 'flipFluid' ? createScene : gasScene ? createMovingColliders
  : new URLSearchParams(location.search).get('scene') === 'wind' ? createWind : createCheckerboard;
const sceneStart = performance.now();
const sceneLifecycle = new URLSearchParams(location.search).get('scene') === 'lightProbes'
  ? await createLightProbes(scene, renderer) : await sceneFactory(scene);
const sceneLoadMs = performance.now() - sceneStart;
const fixedGas = new URLSearchParams(location.search).get('fixedGas') === 'true';
const reviewAdvection = new URLSearchParams(location.search).get('reviewAdvection');
const reviewGrid = new URLSearchParams(location.search).get('reviewGrid')?.split(',').map(Number);
const reviewBricks = new URLSearchParams(location.search).get('reviewBricks');
const reviewParticles = new URLSearchParams(location.search).get('reviewParticles');
const measureStartup = new URLSearchParams(location.search).has('measureStartup');
const constructorStart = performance.now();
const selectedExample = examples.find(({ id }) => id === example);
if (!selectedExample) throw new Error(`Unknown fluid fixture preset ${example}; available: `
  + examples.map(({ id }) => id).join(', '));
const system = await selectedExample.create({
  ...(reviewBricks ? { maxActiveBricks: Number(reviewBricks) } : {}),
  ...(reviewGrid ? { spatialGridOptions: {
    brickSubdivisions: reviewGrid[0], cellSubdivisions: reviewGrid[1],
  } } : {}),
  ...(reviewAdvection ? { advectionMethod: reviewAdvection } : {}),
  ...(fixedGas ? {
  bounds: new THREE.Box3(new THREE.Vector3(-8, -8, -8), new THREE.Vector3(8, 8, 8)),
  boundsPadding: 0,
  spatialGridOptions: { maxBounds: 16 },
  automaticPadding: false,
  } : {}),
});
const constructorMs = performance.now() - constructorStart;
if (new URLSearchParams(location.search).has('reliability')) {
  const records = [];
  const restore = traceComputeBuilds(renderer, record => {
    records.push({ ...record, frame: window.liquidReliabilityFrame,
      qualityPhase: system.modules[0].qualityPreparation?.phase });
    system.modules[0].benchmarks.increment(`preparation/buildCPUms/${record.family}/${record.stage}`, record.cpuMs);
  }, node => labelCompute(node));
  window.fluidBuildTrace = { records, restore };
}
const pressureQuality = new URLSearchParams(location.search).get('pressureQuality');
if (pressureQuality && example === 'flipFluid') {
  system.modules[0].setSpatialGridOptions({ autoVolumeQuality: false, volumeQuality: Number(pressureQuality) });
}
// Long-running numerical regressions keep their original finite source and quality;
// demoLiquid explicitly exercises the current interactive preset instead.
if (example === 'flipFluid' && !new URLSearchParams(location.search).has('demoLiquid')) {
  for (const child of system.subSystems.keys()) {
    system.removeSubSystem(child);
    child.dispose();
  }
  sceneLifecycle.gui({ add(target, key) {
    if (key === 'automaticTipping') target[key] = false;
    return { name() { return this; }, listen() { return this; }, onChange() { return this; } };
  } });
  system.maxParticles = 8000;
  system.duration = 14;
  system.looping = false;
  system.emitters[0].initialValues.lifetime = 60;
  system.modules[0].boundsPolicy = 'Ballistic';
  system.modules[0].setSpatialGridOptions({ brickSubdivisions: 2, cellSubdivisions: 4 });
}
// Self-contained demo factories do not accept simulation constructor overrides.
// Apply the fixed-domain fixture explicitly instead of silently testing the automatic demo domain.
if (fixedGas && system.modules[0] instanceof GasSimulation) {
  const previous = system.modules[0];
  const fixed = new GasSimulation({
    bounds: new THREE.Box3(new THREE.Vector3(-8, -8, -8), new THREE.Vector3(8, 8, 8)),
    automaticPadding: false,
    spatialGridOptions: { brickSubdivisions: reviewGrid?.[0] ?? 2,
      cellSubdivisions: reviewGrid?.[1] ?? 4, maxBounds: 16 },
  });
  system.modules = system.modules.map(module => module === previous ? fixed : module);
  previous.cleanup();
}
if (reviewAdvection) system.modules[0].advectionMethod = reviewAdvection;
if (reviewGrid) system.modules[0].setSpatialGridOptions({
  brickSubdivisions: reviewGrid[0], cellSubdivisions: reviewGrid[1],
});
if (reviewParticles) system.maxParticles = Number(reviewParticles);
// Fixed reference cell widths isolate allocation changes from asynchronous automatic tier adoption.
if (new URLSearchParams(location.search).has('memoryReplay')) {
  system.modules[0].setSpatialGridOptions({ autoVolumeQuality: false,
    volumeQuality: example === 'volumetricSmoke' ? 16 : 8 });
}
// Recorded domain/quality replay excludes wall-clock-dependent guard/readback decisions.
if (new URLSearchParams(location.search).has('memoryControlled')) {
  for (const view of system.renderers) {
    if (view.constructor.name === 'VolumeRenderer') { view.dynamicResolution = false; view.downsample = 1; }
  }
  let fluid = system.modules[0];
  const bounds = example === 'flipFluid'
    ? new THREE.Box3(new THREE.Vector3(-4, -8, -4), new THREE.Vector3(6, 2, 6))
    : new THREE.Box3(new THREE.Vector3(-8, -8, -8), new THREE.Vector3(8, 8, 8));
  if (fluid instanceof GasSimulation) {
    const previous = fluid;
    const configuration = { ...previous, bounds, autoBounds: false, automaticPadding: false, boundsPadding: 0,
      spatialGridOptions: { ...previous.spatialGridOptions, bounds, autoExpand: false, autoShrink: false,
        autoVolumeQuality: false, volumeQuality: example === 'volumetricSmoke' ? 16 : 8 } };
    if (!previous._hasCustomCondition) delete configuration.condition;
    fluid = new GasSimulation(configuration);
    system.modules = system.modules.map(module => module === previous ? fluid : module);
    previous.cleanup();
  }
  fluid.autoBounds = false; fluid.automaticPadding = false; fluid.boundsPadding = 0;
  fluid.bounds.copy(bounds);
  fluid.setSpatialGridOptions({ bounds, autoExpand: false, autoShrink: false,
    autoVolumeQuality: false, volumeQuality: example === 'volumetricSmoke' ? 16 : 8 });
  if (new URLSearchParams(location.search).has('memoryReference')) {
    // Diagnostic reference retains old worst-case output reservations and independent pressure scratch.
    if (fluid instanceof GasSimulation) {
      const create = fluid.createPressureProjection;
      fluid.createPressureProjection = function (...args) {
        const active = this.pressureProjection;
        this.pressureProjection = undefined;
        args[3] = undefined;
        try { return create.apply(this, args); } finally { this.pressureProjection = active; }
      };
    } else {
      const create = fluid.getPressureProjection;
      fluid.getPressureProjection = function (...args) {
        this.pressureScratchSource = undefined;
        return create.apply(this, args);
      };
      const view = system.renderers.find(view => view.constructor.name === 'SurfaceRenderer');
      view.initialTriangles = 524288;
    }
  }
}
// Diagnostic reference: retain pool-wide launch/clear work without changing field operators.
if (new URLSearchParams(location.search).get('reviewDispatch') === 'pool') {
  const gas = system.modules[0];
  const configured = new WeakSet();
  const configure = () => {
    const grid = gas.volumeGrid;
    if (!grid || configured.has(grid)) return;
    configured.add(grid);
    grid.compute = (callback, faces = false, fresh = false) => {
      const size = faces ? (grid.brickSide + 1) ** 3 : grid.cellsPerBrick;
      return Fn(() => {
        const slot = instanceIndex.div(size);
        const selected = grid.slots.element(slot).greaterThan(0);
        If(fresh ? selected.and(grid.isNew(slot.mul(grid.cellsPerBrick))) : selected,
          () => callback(instanceIndex));
      })().compute(grid.capacity * size);
    };
  };
  const ensure = gas.ensureGridResolution;
  gas.ensureGridResolution = function (...args) { ensure.apply(this, args); configure(); };
  configure();
  gas.clearNewBricks = function (renderer) {
    if (!this.clearNewNodes.length) {
      for (const field of [this.velocityCurrent, this.velocityNext, this.densityCurrent, this.densityNext,
        this.colorCurrent, this.colorNext, this.curl, this.visualDensity, this.visualColor]) {
        this.clearNewNodes.push(this.volumeGrid.compute(index => {
          field.element(index).assign(vec4(0));
        }, false, true));
      }
      for (const field of [this.pressureCurrent, this.divergence, this.solid]) {
        this.clearNewNodes.push(this.volumeGrid.compute(index => { field.element(index).assign(0); }, false, true));
      }
    }
    this.clearNewNodes.forEach(node => renderer.compute(node));
  };
}
scene.userData.__rzmps_particleRoot.add(system);
scene.updateMatrixWorld(true);
if (new URLSearchParams(location.search).has('sourceWall')) addGasWall();
const initialTexture = system.modules[0].getVolumeField?.().texture;
const firstDispatches = [];
const backendCalls = [];
const restoreBackend = [];
const compileCalls = [];
const startupSpans = [];
let computeStage = 'unattributed';
let dispatchNames = [];
let startupPhase = 'initialRender';
if (measureStartup) {
  const span = Benchmarks.prototype.span;
  Benchmarks.prototype.span = function (name, callback) {
    const previous = computeStage;
    computeStage = name;
    const start = performance.now();
    try { return span.call(this, name, callback); } finally {
      startupSpans.push({ name, phase: startupPhase, cpuMs: performance.now() - start });
      computeStage = previous;
    }
  };
  restoreBackend.push(() => { Benchmarks.prototype.span = span; });
  const compile = renderer.compileComputeAsync;
  renderer.compileComputeAsync = async function (nodes, ...args) {
    const start = performance.now();
    const pending = compile.call(this, nodes, ...args);
    const submitMs = performance.now() - start;
    await pending;
    compileCalls.push({ phase: startupPhase, nodes: Array.isArray(nodes) ? nodes.length : 1,
      submitMs, names: (Array.isArray(nodes) ? nodes : [nodes]).map(node => node.name),
      wallMs: performance.now() - start });
  };
  restoreBackend.push(() => { renderer.compileComputeAsync = compile; });
  for (const name of ['createStorageAttribute' , 'createIndirectStorageAttribute', 'createIndexAttribute',
    'updateAttribute', 'createComputePipeline', 'createRenderPipeline']) {
    const original = renderer.backend[name];
    renderer.backend[name] = function (...args) {
      const start = performance.now();
      try { return original.apply(this, args); } finally {
        backendCalls.push({ name, phase: startupPhase, stage: computeStage, dispatchNames,
          functions: name === 'createComputePipeline'
            ? [...args[0].computeProgram.code.matchAll(/fn (\w+)\(/g)].map(match => match[1]) : undefined,
          cpuMs: performance.now() - start,
          bytes: name.includes('Attribute') && name !== 'updateAttribute' ? args[0].array.byteLength : 0 });
      }
    };
    restoreBackend.push(() => { renderer.backend[name] = original; });
  }
}
const startupMethods = [];
if (measureStartup) {
  const fluid = system.modules[0];
  for (const name of ['ensureGridResolution', 'refreshBounds', 'readOccupiedFieldBounds',
    'computeTransfer', 'ensureWorkPool', 'computeMovingWalls']) {
    const original = fluid[name];
    if (!original) continue;
    fluid[name] = function (...args) {
      const start = performance.now();
      try { return original.apply(this, args); } finally {
        startupMethods.push({ system: system.name, name, phase: startupPhase, ms: performance.now() - start });
      }
    };
    restoreBackend.push(() => { fluid[name] = original; });
  }
  for (const owner of [system, ...system.subSystems.keys()]) {
    const simulation = owner.gpuSimulation;
    for (const name of ['_getGPUSimulationComputeNode', '_getGPURenderOutputComputeNode',
      '_computeGPUEmissionPhase', '_computeGPUContinuousSubSystemEmissionPhase',
      '_computeGPUCollisionAndModifierPhases']) {
      const original = simulation[name];
      simulation[name] = function (...args) {
        const start = performance.now();
        try { return original.apply(this, args); } finally {
          startupMethods.push({ system: owner.name, name, phase: startupPhase, ms: performance.now() - start });
        }
      };
      restoreBackend.push(() => { simulation[name] = original; });
    }
  }
}
const labelCompute = node => {
  if (node.name) return node.name;
  const owners = [system, ...system.subSystems.keys()].flatMap(owner => [
    ...owner.modules, owner.gpuSimulation, ...owner.renderers.flatMap(view =>
      [view, view.surface, view.surface?.grid, view.surface?.queryGrid, view._gpuChildren]),
  ]).filter(Boolean);
  const seen = new Set(owners);
  for (let depth = 0; depth < 3; depth++) {
    for (const owner of [...owners]) {
      for (const child of [owner.pressureProjection, owner.reduction, owner.boundaryReduction,
        owner.transferReduction, owner.qualityPreparation?.pool?.context,
        owner.qualityPreparation?.pressure, owner.allocation?.pending?.resources]) {
        if (child && !seen.has(child)) { seen.add(child); owners.push(child); }
      }
    }
  }
  const matches = value => value === node || value?.node === node;
  for (const owner of owners) {
    for (const [key, value] of Object.entries(owner)) {
      if (matches(value)) return `${owner.constructor.name}.${key}`;
      if (Array.isArray(value) && value.some(matches)) return `${owner.constructor.name}.${key}`;
      if (value instanceof Map && [...value.values()].some(matches)) return `${owner.constructor.name}.${key}`;
      if (value instanceof Set && [...value].some(matches)) return `${owner.constructor.name}.${key}`;
      if (Array.isArray(value?.nodes) && value.nodes.includes(node)) return `${owner.constructor.name}.${key}.nodes`;
    }
  }
  return '';
};
const compute = renderer.compute.bind(renderer);
if (measureStartup) renderer.compute = function (nodes, ...args) {
  const start = performance.now();
  dispatchNames = (Array.isArray(nodes) ? nodes : [nodes]).map(labelCompute);
  const result = compute(nodes, ...args);
  dispatchNames = [];
  firstDispatches.push({ name: Array.isArray(nodes) ? 'batch' : nodes.name,
    stage: computeStage, phase: startupPhase, ms: performance.now() - start });
  return result;
};
const memoryAttribution = resourceTracking && new URLSearchParams(location.search).has('memoryAttribution')
  ? attributeFluidMemory(resourceTracking, renderer, system, scene) : undefined;
const memoryPhases = memoryAttribution ? [{ phase: 'construction', ...memoryAttribution.scan() }] : [];
const renderStart = performance.now();
await renderer.renderAsync(scene, camera);
const initialRenderMs = performance.now() - renderStart;
let preparationMs = 0;
if (measureStartup && new URLSearchParams(location.search).has('prepareStartup')) {
  startupPhase = 'preparation';
  const start = performance.now();
  const preparing = system.prepare(renderer);
  if (new URLSearchParams(location.search).has('renderDuringPreparation')) {
    let done = false;
    void preparing.finally(() => { done = true; });
    while (!done) {
      await renderer.renderAsync(scene, camera);
      await new Promise(resolve => setTimeout(resolve, 16));
    }
  }
  await preparing;
  preparationMs = performance.now() - start;
  if (memoryAttribution) memoryPhases.push({ phase: 'preparation', ...memoryAttribution.scan() });
}
const cacheSnapshot = () => [system, ...system.subSystems.keys()].map(owner => ({
  name: owner.name, buffers: owner.gpuSimulation._gpuBuffers?.version,
  modules: owner.getModules(['version']).map(module => ({ name: module.constructor.name, version: module.version })),
  modifierKeys: [...owner.gpuSimulation._gpuModifierComputeCaches.keys()],
  simulationKeys: [...owner.gpuSimulation._gpuSimulationComputeCaches.keys()],
  solidKey: owner.modules[0]?.solidCacheKey, collisionKey: owner.modules[0]?.particleCollisionCacheKey,
}));
const preparedCaches = measureStartup ? cacheSnapshot() : undefined;
startupPhase = 'firstUpdate';
const updateStart = performance.now();
system.advanceFrames(1, 1 / 60);
const firstUpdateCpuMs = performance.now() - updateStart;
if (measureStartup) {
  await renderer.backend.device.queue.onSubmittedWorkDone();
  const firstUpdateFencedMs = performance.now() - updateStart;
  startupPhase = 'firstPopulatedRender';
  const populatedStart = performance.now();
  await renderer.renderAsync(scene, camera);
  await renderer.backend.device.queue.onSubmittedWorkDone();
  const firstPopulatedRenderMs = performance.now() - populatedStart;
  const firstPopulatedFrameMs = performance.now() - startupStart;
  restoreBackend.forEach(restore => restore());
  renderer.compute = compute;
  window.fluidStartup = { rendererInitMs, sceneLoadMs, constructorMs, initialRenderMs,
    preparationMs, firstUpdateCpuMs, firstUpdateFencedMs, firstPopulatedRenderMs, firstPopulatedFrameMs,
    colliderPreparation: system.modules[0].fluidColliders?.map(collider => ({
      resolution: collider.bakedFieldResolution, metrics: { ...collider.gpuField?.metrics },
    })),
    preparedCaches, populatedCaches: cacheSnapshot(),
    firstUsePrograms: backendCalls.filter(call => call.name === 'createComputePipeline'
      && call.phase === 'firstUpdate'),
    backendCalls, compileCalls, startupSpans, startupMethods,
    textureRetained: initialTexture === system.modules[0].getVolumeField?.().texture,
    dispatches: firstDispatches.length,
    slowestDispatches: firstDispatches.sort((a, b) => b.ms - a.ms).slice(0, 6) };
}
const flip = system.modules[0];
if (example === 'flipFluid' && new URLSearchParams(location.search).get('reviewLiquidWork') === 'dense') {
  flip.workGrid.computeDense = (callback, faces = false) => Fn(() => callback(instanceIndex))()
    .compute((flip.resolution + (faces ? 1 : 0)) ** 3);
  flip.gatherCacheKey = '';
  flip.forceNodeCompute = undefined;
  flip.pressureProjection?.dispose();
  flip.pressureProjection = undefined;
  Object.defineProperty(flip, 'cacheSolidOccupancy', { get: () => false });
}
if (memoryAttribution) memoryPhases.push({ phase: 'first populated', ...memoryAttribution.scan() });
window.debugFluid = { renderer, scene, system, flip, camera, THREE, sceneLifecycle, resourceTracking,
  memoryAttribution, memoryPhases, readField, cellCenters,
  gpu: { Fn, If, instanceIndex, storage, vec4, StorageBufferAttribute } };
async function readField(attribute, channels = 4) {
  const values = new Float32Array(await renderer.getArrayBufferAsync(attribute));
  // Gas stores fields in its volume grid; FLIP stores them in its sparse work grid.
  const grid = flip.volumeGrid ?? flip.workGrid;
  if (!grid) return values;
  const pages = new Uint32Array(await renderer.getArrayBufferAsync(grid.pagesAttribute));
  // Automatic domains are rectangular, so index the dense copy by the grid's per-axis dimensions.
  const { x: nx, y: ny, z: nz } = grid.gridDimensions, b = grid.brickSide;
  const bx = nx / b, by = ny / b;
  const dense = new Float32Array(nx * ny * nz * channels);
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const page = pages[Math.floor(x / b) + bx * (Math.floor(y / b) + by * Math.floor(z / b))];
    if (!page) continue;
    const packed = (page - 1) * b ** 3 + x % b + b * (y % b + b * (z % b));
    const index = x + nx * (y + ny * z);
    dense.set(values.subarray(packed * channels, (packed + 1) * channels), index * channels);
  }
  return dense;
}
/** Per-axis cell counts of the dense layouts returned by readField and readFaces. */
function fieldDimensions() {
  const grid = flip.volumeGrid ?? flip.workGrid;
  return grid ? grid.gridDimensions.toArray() : [flip.resolution, flip.resolution, flip.resolution];
}
/** Dense MAC faces indexed x + (nx + 1) * (y + (ny + 1) * z), one face axis per vec4 channel. */
async function readFaces() {
  const values = new Float32Array(await renderer.getArrayBufferAsync(flip.pressureProjection.attribute));
  const grid = flip.volumeGrid;
  if (!grid) return values;
  const pages = new Uint32Array(await renderer.getArrayBufferAsync(grid.pagesAttribute));
  const [nx, ny, nz] = fieldDimensions(), sx = nx + 1, sy = ny + 1, b = grid.brickSide, bs = b + 1;
  const bricks = [nx / b, ny / b, nz / b];
  const dense = new Float32Array(sx * sy * (nz + 1) * 4);
  const owner = c => c.map((value, i) => Math.max(0, Math.min(bricks[i] - 1, Math.floor(value / b))));
  const pageAt = c => pages[c[0] + bricks[0] * (c[1] + bricks[1] * c[2])];
  for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    for (let axis = 0; axis < 3; axis++) {
      const c = [x, y, z];
      let brick = owner(c);
      if (!pageAt(brick)) {
        const lower = [...c];
        lower[axis]--;
        brick = owner(lower);
      }
      const page = pageAt(brick);
      if (!page) continue;
      const local = c.map((value, i) => value - brick[i] * b);
      if (local.some(value => value < 0 || value > b)) continue;
      const index = (page - 1) * bs ** 3 + local[0] + bs * (local[1] + bs * local[2]);
      dense[4 * (x + sx * (y + sy * z)) + axis] = values[4 * index + axis];
    }
  }
  return dense;
}
/** Makes every gas brick resident. Pool growth is asynchronous, so callers must await it. */
async function activateDiagnosticGasDomain() {
  if (!flip.volumeGrid) return;
  const capacity = flip.volumeGrid.brickCount;
  if (flip.maxActiveBricks !== capacity) {
    flip.maxActiveBricks = capacity;
    system.advanceFrames(1, 1 / 60);
  }
  await flip.growBrickPool(renderer, capacity);
  const grid = flip.volumeGrid;
  renderer.compute(Fn(() => {
    grid.pages.element(instanceIndex).assign(instanceIndex.add(1));
    grid.slots.element(instanceIndex).assign(instanceIndex.add(1));
  })().compute(capacity));
  grid.updateDispatch(renderer);
  renderer.compute(flip.computeCells(index => {
    flip.faceOpenness.element(index).assign(flip.solid.element(index).greaterThan(0).select(vec4(0), vec4(1)));
    flip.solidVelocity.element(index).assign(vec4(0));
  }));
}
window.probe = async (start, end, radius = 0.06) => {
  const output = new StorageBufferAttribute(new Float32Array(12), 4);
  const target = storage(output, 'vec4', 3);
  const node = Fn(() => {
    const hit = flip.particleCollisionBackend.queryCapsule(vec3(...start), vec3(...end), float(radius));
    target.element(0).assign(vec4(hit.get('point'), hit.get('found').select(1, 0)));
    target.element(1).assign(vec4(hit.get('normal'), hit.get('distanceSq')));
    target.element(2).assign(vec4(hit.get('capsulePoint'), 0));
  })().compute(1);
  renderer.compute(node);
  return [...new Float32Array(await renderer.getArrayBufferAsync(output))];
};
/** World-space center of a cell in the dense layout returned by readField, x fastest. */
function cellCenters(fluid) {
  const origin = fluid.bounds.min, size = fluid.cellSize;
  const n = (fluid.volumeGrid ?? fluid.workGrid)?.gridDimensions ?? new THREE.Vector3().setScalar(fluid.resolution);
  return index => [index % n.x, Math.floor(index / n.x) % n.y, Math.floor(index / (n.x * n.y))]
    .map((value, axis) => origin.getComponent(axis) + (value + 0.5) * size);
}

window.runFrames = async (frames, dt = 1 / 60) => {
  for (let i = 0; i < frames; i++) {
    sceneLifecycle?.update?.(dt);
    system.advanceFrames(1, dt);
    if (i % 60 === 0) await renderer.backend.device.queue.onSubmittedWorkDone();
  }
  await renderer.renderAsync(scene, camera);
  const particles = await system.selectiveReadback(16000, ['position', 'velocity', 'time']);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let speed = 0, inContainer = 0, newbornSpeed = 0;
  for (const { particle: p } of particles) {
    if (!p.alive) continue;
    p.position.toArray().forEach((v, i) => { min[i] = Math.min(min[i], v); max[i] = Math.max(max[i], v); });
    speed = Math.max(speed, p.velocity.length());
    if (p.time < 0.001) newbornSpeed = Math.max(newbornSpeed, p.velocity.length());
    if (p.position.y > -2.9 && p.position.y < -1.1
      && p.position.x > -1.7 && p.position.x < 2.7 && Math.abs(p.position.z) < 1.7) {
      inContainer += 1;
    }
  }
  let field;
  if (flip.densityCurrent) {
    const values = await readField(flip.densityCurrent.value);
    const cellCenter = cellCenters(flip);
    let sum = 0, peak = 0, heat = 0, centroidX = 0, centroidY = 0;
    for (let i = 0; i < values.length; i += 4) {
      sum += values[i];
      const center = cellCenter(i / 4);
      centroidX += values[i] * center[0];
      centroidY += values[i] * center[1];
      peak = Math.max(peak, values[i]);
      heat += values[i + 1];
    }
    const velocities = await readField(flip.velocityCurrentAttribute);
    const colors = await readField(flip.colorCurrent.value);
    let energy = 0, coolEnergy = 0, coolDensity = 0;
    let negative = 0, nonfinite = 0, maxColorError = 0, maxTemperatureError = 0;
    let minTemperature = Infinity, maxTemperature = -Infinity, maxColor = 0;
    let gaussianError = 0, expectedSum = 0;
    for (let i = 0; i < values.length; i += 4) {
      const speedSq = velocities[i] ** 2 + velocities[i + 1] ** 2 + velocities[i + 2] ** 2;
      energy += speedSq * values[i];
      if (values[i + 1] / Math.max(values[i], 1e-6) < 0.25) {
        coolEnergy += speedSq * values[i];
        coolDensity += values[i];
      }
      if (values[i] < -1e-7) negative += 1;
      if (values[i] > 1e-6) {
        const temperature = values[i + 1] / values[i];
        minTemperature = Math.min(minTemperature, temperature);
        maxTemperature = Math.max(maxTemperature, temperature);
        maxColor = Math.max(maxColor, colors[i] / values[i], colors[i + 1] / values[i], colors[i + 2] / values[i]);
      }
      if (![values[i], values[i + 1], ...velocities.subarray(i, i + 3)].every(Number.isFinite)) nonfinite += 1;
      if (window.gaussianTime !== undefined) {
        maxTemperatureError = Math.max(maxTemperatureError, Math.abs(values[i + 1] - values[i] * 0.8));
        [0.2, 0.4, 0.8].forEach((ratio, channel) => {
          maxColorError = Math.max(maxColorError, Math.abs(colors[i + channel] - values[i] * ratio));
        });
        const [cx, y, z] = cellCenter(i / 4);
        const x = cx - 0.3 * window.gaussianTime;
        const expected = Math.exp(-(x * x + y * y + z * z) / (2 * 0.35 ** 2));
        gaussianError += Math.abs(values[i] - expected);
        expectedSum += expected;
      }
    }
    field = { sum, peak, heat, centroidY: centroidY / Math.max(sum, 1e-6), centroidX: centroidX / Math.max(sum, 1e-6),
      rmsSpeed: Math.sqrt(energy / Math.max(sum, 1e-6)),
      coolSpeed: Math.sqrt(coolEnergy / Math.max(coolDensity, 1e-6)), coolDensity,
      negative, nonfinite, minTemperature, maxTemperature, maxColor,
      maxColorError, maxTemperatureError, gaussianError: gaussianError / Math.max(expectedSum, 1e-6) };
  }
  return { count: particles.filter((p) => p.valid).length, min, max, speed, newbornSpeed, inContainer, field };
};
window.moveParticle = (position, velocity = [0, 0, 0], slot = 0, speed) => {
  const buffers = system.gpuSimulation._gpuBuffers;
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(undefined, true);
    If(instanceIndex.equal(uint(slot)), () => {
      particle.position.assign(vec3(...position));
      particle.velocity.assign(vec3(...velocity));
      if (speed !== undefined) particle.speed.assign(speed);
      buffers.storage.storeParticle(particle);
    });
  })().compute(buffers.count));
};
window.seedGas = async (kind = 'rotating') => {
  await activateDiagnosticGasDomain();
  // Analytic fields measure transport alone; live preset sources would keep injecting gas.
  window.stopGasSources();
  flip.pressureProjection?.invalidate();
  const gaussian = ['gaussian', 'wall', 'mixed'].includes(kind);
  window.gaussianTime = kind === 'gaussian' ? 0 : undefined;
  flip.automaticPadding = false;
  flip.externalForce.set(0, 0, 0);
  flip.buoyancy = 0;
  flip.weight = 0;
  flip.turbulenceNoiseStrength = 0;
  flip.velocityDissipation = 0;
  if (gaussian) {
    flip.densityDissipation = 0;
    flip.colorDissipation = 0;
    flip.temperatureDissipation = 0;
    flip.densityCutoff = 0;
  }
  renderer.compute(flip.computeCells(index => {
    const center = flip.cellCenter(flip.cellCoordinate(index));
    const radius = center.length();
    const density = gaussian ? radius.mul(radius).div(-2 * 0.35 ** 2).exp()
      .mul(kind === 'wall' ? center.x.lessThan(0.5).select(1, 0) : float(1))
      : radius.lessThan(1.25).select(1, 0);
    const spin = float(1).sub(radius.div(2)).max(0);
    const velocity = kind === 'uniform' || gaussian ? vec3(0.3, 0, 0)
      : vec3(center.y.negate(), center.x, 0).mul(spin);
    const heat = kind === 'mixed' ? center.x.lessThan(0).select(1, 0) : float(0.8);
    flip.densityCurrent.element(index).assign(vec4(density, gaussian ? density.mul(heat) : float(0), 0, 0));
    flip.colorCurrent.element(index).assign(kind === 'mixed'
      ? vec4(density.mul(heat), 0, density.mul(float(1).sub(heat)), 0) : gaussian
      ? vec4(density.mul(0.2), density.mul(0.4), density.mul(0.8), 0)
      : vec4(density, density, density, 0));
    flip.velocityCurrent.element(index).assign(vec4(velocity, 0));
  }));
};
function addGasWall() {
  const wall = FluidCollider.Box({}, 0.5, 20, 20);
  wall.position.x = 0.75;
  system.updateWorldMatrix(true, false);
  wall.applyMatrix4(system.matrixWorld);
  scene.add(wall);
  wall.updateWorldMatrix(true, true);
}
window.addGasWall = addGasWall;
window.seedGasSource = (remaining = 1, alpha = 1) => {
  system.emitters.forEach(emitter => { emitter.rate = 0; emitter.rateOverDistance = 0; });
  flip.externalForce.set(0, 0, 0);
  flip.buoyancy = flip.weight = flip.turbulenceNoiseStrength = flip.vorticityStrength = 0;
  flip.velocityDissipation = flip.densityDissipation = flip.colorDissipation = 0;
  flip.temperatureDissipation = flip.scalarDiffusion = flip.velocitySourceStrength = 0;
  flip.automaticPadding = false;
  flip.sourceStrength = 1;
  flip.sourceTemperature = 1;
  flip.temperatureOverLifetime = 1;
  system.gravity.set(0, 0, 0);
  const buffers = system.gpuSimulation._gpuBuffers;
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(undefined, true);
    particle.alive.assign(instanceIndex.equal(0).select(uint(1), uint(0)));
    particle.position.assign(vec3(0));
    particle.velocity.assign(vec3(0));
    particle.scale.assign(vec3(0.2));
    particle.color.assign(vec3(0.2, 0.4, 0.8));
    particle.mass.assign(1);
    particle.alpha.assign(alpha);
    particle.speed.assign(0);
    particle.lifetime.assign(1);
    particle.realtime.assign((1 - remaining) * 1000);
    particle.time.assign(1 - remaining);
    buffers.storage.storeParticle(particle);
  })().compute(buffers.count));
  renderer.compute(flip.computeCells(index => {
    flip.densityCurrent.element(index).assign(vec4(0));
    flip.colorCurrent.element(index).assign(vec4(0));
    flip.velocityCurrent.element(index).assign(vec4(0));
  }));
  flip.pressureProjection?.invalidate();
};
window.seedGasSourceSamples = samples => {
  window.seedGasSource();
  system.modules.filter(module => module.constructor.name === 'TransformByNoise')
    .forEach(module => { module.options.strength = 0; });
  system.modules.filter(module => module.constructor.name === 'ForceOverLifetime')
    .forEach(module => { module.options.force = new THREE.Vector3(); });
  const buffers = system.gpuSimulation._gpuBuffers;
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(undefined, true);
    particle.alive.assign(0);
    samples.forEach((sample, slot) => {
      If(instanceIndex.equal(slot), () => {
        particle.alive.assign(1);
        particle.position.assign(vec3(...sample.position));
        particle.velocity.assign(vec3(...(sample.velocity ?? [0, 0, 0])));
        particle.scale.assign(vec3(...sample.scale));
        particle.color.assign(vec3(...sample.color));
        particle.alpha.assign(sample.alpha);
        particle.mass.assign(sample.mass ?? 1);
        particle.tagMask.assign(uint(sample.tagMask ?? 0));
        particle.lifetime.assign(1);
        particle.realtime.assign(0);
        particle.time.assign(0);
        buffers.storage.storeParticle(particle);
      });
    });
    buffers.storage.storeParticle(particle);
  })().compute(buffers.count));
};
window.readGasSourceState = async () => {
  const visual = new Float32Array(await renderer.getArrayBufferAsync(flip.visualAttribute));
  return {
    density: await readField(flip.densityCurrent.value),
    color: await readField(flip.colorCurrent.value),
    velocity: await readField(flip.velocityCurrent.value),
    visual,
  };
};
window.stopGasSources = () => {
  system.emitters.forEach(emitter => { emitter.rate = emitter.rateOverDistance = 0; });
  const buffers = system.gpuSimulation._gpuBuffers;
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(undefined, true);
    particle.alive.assign(uint(0));
    buffers.storage.storeParticle(particle);
  })().compute(buffers.count));
};
window.gasWallMetrics = async () => {
  const values = await readField(flip.densityCurrent.value);
  const solid = await readField(flip.solidAttribute, 1);
  // Partially covered cells keep their open volume; only cells with no fluid fraction must stay empty.
  const openness = await readField(flip.boundaryAttribute);
  const center = cellCenters(flip);
  let leaked = 0, occupiedDensity = 0, solidCells = 0;
  for (let index = 0; index < solid.length; index++) {
    if (center(index)[0] > 1) leaked += values[index * 4];
    if (solid[index] > 0.5) {
      if (openness[index * 4 + 3] <= 0) occupiedDensity += values[index * 4];
      solidCells += 1;
    }
  }
  return { leaked, occupiedDensity, solidCells };
};
window.projectGas = async (iterations, mode = 'smooth', fullDomain = true) => {
  if (fullDomain) await activateDiagnosticGasDomain();
  flip.pressureIterations = iterations;
  const seed = flip.computeCells(index => {
    const center = flip.cellCenter(flip.cellCoordinate(index));
    const speed = mode === 'checkerboard'
      ? flip.cellCoordinate(index).x.mod(2).equal(0).select(1, -1)
      : center.x.mul(mode === 'waves' ? Math.PI : Math.PI / 8).sin();
    flip.velocityNext.element(index).assign(vec4(speed, 0, 0, 0));
  });
  renderer.compute(seed);
  flip.solveProjection(renderer, flip.velocityNext, flip.velocityCurrent, false, flip.solid);
  const input = await readField(flip.velocityNextAttribute);
  const output = await readField(flip.velocityCurrentAttribute);
  const divergence = values => {
    let central = 0, forward = 0, count = 0;
    const [nx, ny, nz] = fieldDimensions(), h = flip.cellSize, dy = nx, dz = nx * ny;
    for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
      const i = x + nx * (y + ny * z);
      const center = (values[(i + 1) * 4] - values[(i - 1) * 4]
        + values[(i + dy) * 4 + 1] - values[(i - dy) * 4 + 1]
        + values[(i + dz) * 4 + 2] - values[(i - dz) * 4 + 2]) / (2 * h);
      const face = (values[(i + 1) * 4] - values[i * 4]
        + values[(i + dy) * 4 + 1] - values[i * 4 + 1]
        + values[(i + dz) * 4 + 2] - values[i * 4 + 2]) / h;
      central += center * center;
      forward += face * face;
      count++;
    }
    return { central: Math.sqrt(central / count), forward: Math.sqrt(forward / count) };
  };
  window.lastProjectionMetrics = { before: divergence(input), after: divergence(output) };
  if (flip.pressureProjection) {
    const faces = await readFaces();
    const pressure = await readField(flip.pressureCurrentAttribute, 1);
    const rhs = await readField(flip.divergenceAttribute, 1);
    const solids = await readField(flip.solidAttribute, 1);
    const dimensions = fieldDimensions(), [nx, ny, nz] = dimensions, h = flip.cellSize;
    const grid = flip.volumeGrid;
    const pages = grid ? new Uint32Array(await renderer.getArrayBufferAsync(grid.pagesAttribute)) : undefined;
    const active = (x, y, z) => {
      if (!grid) return true;
      const b = grid.brickSide, bx = nx / b, by = ny / b;
      return pages[Math.floor(x / b) + bx * (Math.floor(y / b) + by * Math.floor(z / b))] > 0;
    };
    const cell = (x, y, z) => x + nx * (y + ny * z);
    const face = (x, y, z, axis) => faces[4 * (x + (nx + 1) * (y + (ny + 1) * z)) + axis];
    let before = 0, after = 0, residualError = 0, blockedFlux = 0, count = 0;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = cell(x, y, z);
      if (solids[i] >= 0.5 || !active(x, y, z)) continue;
      const projected = (face(x + 1, y, z, 0) - face(x, y, z, 0)
        + face(x, y + 1, z, 1) - face(x, y, z, 1)
        + face(x, y, z + 1, 2) - face(x, y, z, 2)) / h;
      let laplacian = 0;
      for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
        const c = [x, y, z];
        c[axis] += sign;
        if (c[axis] < 0 || c[axis] >= dimensions[axis]) laplacian -= 2 * pressure[i];
        else if (solids[cell(...c)] < 0.5) laplacian += pressure[cell(...c)] - pressure[i];
        else {
          const f = [x, y, z];
          if (sign > 0) f[axis]++;
          blockedFlux = Math.max(blockedFlux, Math.abs(face(...f, axis)));
        }
      }
      before += rhs[i] ** 2;
      after += projected ** 2;
      residualError = Math.max(residualError, Math.abs(projected - (rhs[i] - laplacian / h ** 2)));
      count++;
    }
    window.lastProjectionMetrics.faces = {
      before: Math.sqrt(before / count), after: Math.sqrt(after / count), residualError, blockedFlux,
    };
  }
  return output.reduce((error, value, index) => index % 4 === 0
    ? Math.max(error, Math.abs(value - input[index])) : error, 0);
};
window.fluidPacking = async () => {
  const samples = await system.selectiveReadback(16000, ['position', 'velocity', 'scale']);
  const points = samples.filter(({ particle }) => particle.alive).map(({ particle }) => ({
    position: particle.position.toArray(),
    diameter: Math.max(...particle.scale.toArray().map(Math.abs)) * flip.particleSpacing,
  }));
  const width = Math.max(...points.map(p => p.diameter), 1e-4);
  const buckets = new Map();
  const key = c => c.join(',');
  for (const [i, p] of points.entries()) {
    p.cell = p.position.map(v => Math.floor(v / width));
    const k = key(p.cell);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(i);
  }
  const ratios = points.map((p, i) => {
    let closest = Infinity;
    for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const indices = buckets.get(key([p.cell[0] + x, p.cell[1] + y, p.cell[2] + z])) ?? [];
      for (const j of indices) if (i !== j) {
        const q = points[j];
        const distance = Math.hypot(...p.position.map((v, axis) => v - q.position[axis]));
        closest = Math.min(closest, distance / ((p.diameter + q.diameter) * 0.5));
      }
    }
    return closest;
  }).sort((a, b) => a - b);
  const pressure = await readField(flip.pressureCurrentAttribute, 1);
  return { count: points.length, nearCoincident: ratios.filter(r => r < 0.1).length / points.length,
    compressed: ratios.filter(r => r < 0.5).length / points.length,
    medianSpacing: ratios[Math.floor(ratios.length / 2)],
    pressureMin: pressure.reduce((a, b) => Math.min(a, b), 0),
    pressureMax: pressure.reduce((a, b) => Math.max(a, b), 0) };
};
window.seedFLIPPair = (distance = 0, sizes = [0.1, 0.1], wallContact = false) => {
  system.emitters.forEach(emitter => { emitter.rate = 0; emitter.rateOverDistance = 0; });
  system.gravity.set(0, 0, 0);
  flip.externalForce.set(0, 0, 0);
  flip.pressureIterations = 0;
  flip.picRatio = 0;
  flip.particleSpacing = 1;
  flip.particleSeparation = 0.5;
  const buffers = system.gpuSimulation._gpuBuffers;
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(undefined, true);
    particle.alive.assign(instanceIndex.lessThan(2).select(uint(1), uint(0)));
    const x = wallContact ? 0.5 - sizes[0] * 0.5 + 1e-4 : 0;
    particle.position.assign(instanceIndex.equal(0).select(vec3(x, 3, 0), vec3(x + distance, 3, 0)));
    particle.velocity.assign(vec3(0));
    particle.scale.assign(vec3(instanceIndex.equal(0).select(sizes[0], sizes[1])));
    particle.mass.assign(1);
    particle.speed.assign(1);
    particle.lifetime.assign(60);
    particle.realtime.assign(0);
    particle.time.assign(0);
    buffers.storage.storeParticle(particle);
  })().compute(buffers.count));
};
window.readLivePositions = async () => (await system.selectiveReadback(16000, ['position']))
  .filter(({ particle }) => particle.alive).map(({ particle }) => particle.position.toArray());
window.ready = true;
window.testMovingFluidWall = async () => {
  // Motion history is scoped to one completed solver step. Extra CFL substeps legitimately
  // expire motion before this fixture's final assertion, so isolate the same-step contract.
  flip.adaptiveTimestep = false;
  const colliders = [];
  scene.traverse(object => { if (object instanceof FluidCollider) colliders.push(object); });
  colliders.forEach(collider => collider.removeFromParent());
  window.seedFLIPPair(0.3);
  flip.particleSeparation = 0;
  const wall = FluidCollider.Box({ updatePolicy: 'transform-dynamic', gridOccupancy: false }, 0.04, 4, 4);
  wall.position.set(-1, system.getWorldPosition(new THREE.Vector3()).y + 3, 0);
  scene.add(wall);
  system.advanceFrames(1, 1 / 60);
  const before = { ...flip.particleCollisionBackend.stats };
  wall.position.x = 1;
  system.advanceFrames(1, 1 / 60);
  const moved = (await system.selectiveReadback(16000, ['position', 'velocity']))
    .filter(({ particle }) => particle.alive).map(({ particle }) => ({
      position: particle.position.toArray(), velocity: particle.velocity.toArray(),
    }));
  return { moved, motion: flip.particleCollisionBackend.hasMotion,
    before, stats: { ...flip.particleCollisionBackend.stats } };
};
window.seedUniformGas = async () => {
  await activateDiagnosticGasDomain();
  window.seedGasSource(0, 0);
  renderer.compute(flip.computeCells(index => {
    flip.densityCurrent.element(index).assign(vec4(0.5, 0.25, 0, 0));
    flip.colorCurrent.element(index).assign(vec4(0.1, 0.2, 0.4, 0));
    flip.velocityCurrent.element(index).assign(vec4(0.3, 0, 0, 0));
  }));
  flip.pressureProjection?.invalidate();
};
window.gasCapFlux = async () => {
  const values = await readFaces();
  const dimensions = fieldDimensions(), sx = dimensions[0] + 1, sy = dimensions[1] + 1;
  let flux = 0;
  for (let axis = 0; axis < 3; axis++) {
    const [u, v] = [0, 1, 2].filter(other => other !== axis);
    for (let a = 0; a < dimensions[u]; a++) for (let b = 0; b < dimensions[v]; b++) {
      for (const edge of [0, dimensions[axis]]) {
        const c = [0, 0, 0];
        c[axis] = edge; c[u] = a; c[v] = b;
        flux = Math.max(flux, Math.abs(values[4 * (c[0] + sx * (c[1] + sy * c[2])) + axis]));
      }
    }
  }
  return flux;
};

// Exercise a malformed hash chain without relying on an intermittent browser hang to reproduce it.
window.checkGridBoundsAndCycle = async () => {
  const grid = flip.spatialGrid;
  grid.setOptions({ autoExpand: true, maxBounds: 4 });
  const buffers = system.gpuSimulation._gpuBuffers;
  // Force a genuine automatic expansion request well beyond the cap.
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(uint(0), true);
    particle.alive.assign(uint(1));
    particle.position.assign(vec3(20, 0, 0));
    buffers.storage.storeParticle(particle);
  })().compute(1));
  grid.rebuild(renderer, buffers, Symbol('capped-grid-check'));
  const bounds = await grid.readBounds(renderer);
  // Volume quality can resolve fewer cells than cellsPerAxis; address the grid by its active dimensions.
  const dimensions = grid.gridDimensions;
  const coordinate = dimensions.clone().divideScalar(2).floor();
  const position = coordinate.clone().addScalar(0.5)
    .multiply(bounds.getSize(new THREE.Vector3()).divide(dimensions)).add(bounds.min);
  const bucket = grid.constructor.hashCoordinate(coordinate, grid.hashCapacity);
  const heads = storage(grid.headAttribute, 'uint', grid.headAttribute.count);
  const coordinates = storage(grid.coordinateAttribute, 'ivec4', grid.coordinateAttribute.count);
  const output = new StorageBufferAttribute(new Float32Array(4), 4);
  const result = storage(output, 'vec4', 1);
  renderer.compute(Fn(() => {
    const particle = buffers.storage.createParticle(uint(0), true);
    particle.alive.assign(uint(1));
    particle.position.assign(vec3(position));
    buffers.storage.storeParticle(particle);
    heads.element(bucket).assign(uint(1));
    heads.element(grid.hashCapacity).assign(uint(1)); // Slot zero links to itself.
    coordinates.element(0).assign(ivec4(coordinate.x, coordinate.y, coordinate.z, particle.generation));
  })().compute(1));
  renderer.compute(Fn(() => {
    const count = float(0).toVar();
    grid.forEachParticleInRadius(vec3(position), float(1e-5), () => { count.addAssign(1); });
    result.element(0).assign(vec4(count, float(grid.nearestParticleIndexNode(vec3(position), float(1e-5))), 0, 0));
  })().compute(1));
  const values = new Float32Array(await renderer.getArrayBufferAsync(output));
  output.dispose();
  return { bounds: bounds.getSize(new THREE.Vector3()).toArray(),
    visits: values[0], nearest: values[1], capacity: grid.capacity };
};
