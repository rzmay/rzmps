import traceComputeBuilds from './traceComputeBuilds.js';
import { passTimer } from '../../../../benchmarks/lib/passTimer.js';
import { createSpatialDomain } from '../../../../packages/rzmps/src/spatial/structures/spatialGridDomain.utils.ts';
import { float } from 'three/tsl';

/** Forced same-workload 2x quality changes: background preparation and committed migration are separate. */
export default async function profileGasQualityTransition(fixture) {
  const { system, renderer, scene, camera, flip: gas } = fixture;
  const device = renderer.backend.device, grid = gas.spatialGrid;
  const volume = system.renderers.find(view => view.constructor.name === 'VolumeRenderer');
  const nextFrame = () => new Promise(requestAnimationFrame);
  const renderFrame = () => {
    system.advanceFrames(1, 1 / 60);
    renderer.render(scene, camera);
  };
  for (let i = 0; i < 45; i++) renderFrame();
  await device.queue.onSubmittedWorkDone();

  // Hold physical coverage and quality requests fixed to isolate the actual preparation/adoption path.
  // The live simulation and renderer keep advancing on RAF while replacement programs prepare.
  gas.automaticPadding = false;
  gas.boundsGeneration++;
  gas.pendingBounds = undefined;
  grid.autoVolumeQuality = false;
  const results = [];
  for (const reference of [16, 8]) {
    const from = gas.cellSize, target = reference / grid.cellsPerAxis;
    if (from === target) continue;
    const domain = createSpatialDomain(gas.bounds, grid.cellsPerAxis, 2 ** grid.cellSubdivisions,
      { ...grid, minVolumeQuality: reference, maxVolumeQuality: reference });
    const records = { builds: [], compiles: [], pipelines: [], allocations: [], frames: [], stages: [] };
    let stage = 'allocation / graph setup', dispatchStage = 'frame/compute';
    const restores = [];
    const wrap = (owner, name, handler) => {
      const original = owner[name];
      owner[name] = handler(original.bind(owner));
      restores.push(() => { owner[name] = original; });
    };
    const started = performance.now();
    const restoreTrace = traceComputeBuilds(renderer, row => records.builds.push({ ...row, phase: stage }));
    for (const name of ['createBuffer', 'createTexture']) {
      wrap(device, name, original => descriptor => {
        const start = performance.now(), resource = original(descriptor);
        records.allocations.push({ kind: name, stage, start, cpuMs: performance.now() - start,
          size: descriptor.size });
        return resource;
      });
    }
    for (const name of ['createComputePipeline', 'createComputePipelineAsync']) {
      wrap(device, name, original => (...args) => {
        const start = performance.now(), result = original(...args);
        const row = { stage, start, cpuMs: performance.now() - start, async: name.endsWith('Async') };
        records.pipelines.push(row);
        if (row.async) void result.then(() => { row.wallMs = performance.now() - start; });
        return result;
      });
    }
    wrap(renderer, 'compileComputeAsync', original => (...args) => {
      const start = performance.now(), result = original(...args);
      const row = { stage, start, submissionMs: performance.now() - start,
        nodes: args[0].map(node => node.name || 'compute') };
      records.compiles.push(row);
      return result.finally(() => { row.wallMs = performance.now() - start; });
    });
    wrap(gas, 'remapFields', original => (...args) => {
      const previous = dispatchStage;
      dispatchStage = 'quality/migration';
      try { return original(...args); } finally { dispatchStage = previous; }
    });
    const timer = passTimer(device, renderer.backend, type => type === 'render' ? 'frame/render' : dispatchStage);
    try {
      gas.prepareQualityChange(domain, renderer);
      const candidate = gas.qualityPreparation;
      let currentStage = stage, stageStart = started;
      Object.defineProperty(candidate, 'stage', {
        configurable: true,
        get: () => currentStage,
        set: value => {
          const end = performance.now();
          records.stages.push({ stage: currentStage, start: stageStart, wallMs: end - stageStart });
          currentStage = stage = value;
          stageStart = end;
        },
      });
      while (!gas.prepareQualityChange(domain, renderer)) {
        if (performance.now() - started > 20000) throw new Error(`Quality preparation timed out in ${stage}`);
        if (candidate.error) throw candidate.error;
        await nextFrame();
        const start = performance.now();
        renderFrame();
        records.frames.push({ start, cpuMs: performance.now() - start, stage });
      }
      if (candidate.error) throw candidate.error;
      if (!candidate.grid) throw new Error('Quality preparation was blocked by resident capacity.');
      const preparationWallMs = performance.now() - started;
      records.stages.push({ stage: currentStage, start: stageStart,
        wallMs: performance.now() - stageStart });
      const boundary = { builds: records.builds.length, pipelines: records.pipelines.length };
      const preparedCapacity = candidate.grid.capacity;
      const scalarInputsPrepared = [gas.densityCurrent, gas.densityNext].every(input =>
        candidate.programs.velocityNodes.has(input) && candidate.programs.sourceNodes.has(input));
      if (!scalarInputsPrepared) throw new Error('Quality preparation omitted a scalar buffer identity.');

      // Commit the prepared directory exactly as ensureGridResolution does for a deferred quality change.
      // This bypasses only the one-second quality-policy hysteresis, not compilation or field migration.
      await nextFrame();
      stage = 'adoption';
      const commitStart = performance.now();
      timer.start();
      grid.volumeQuality = reference;
      grid.setBounds(domain.bounds);
      gas.bounds.copy(domain.bounds);
      gas.boundsMinNode.value.copy(domain.bounds.min);
      gas.ensureGridResolution(renderer, grid);
      const adoptionCPUms = performance.now() - commitStart;
      renderFrame();
      const queue = device.queue.onSubmittedWorkDone().then(() => performance.now());
      const gpu = await timer.finish(), completed = await queue;
      const diagnostics = await gas.readGridDiagnostics(renderer);
      results.push({ from, to: gas.cellSize, preparationWallMs, adoptionCPUms,
        commitFencedWallMs: completed - commitStart, gpu, boundary, diagnostics,
        scalarInputsPrepared, preparedCapacity, residentCapacity: gas.volumeGrid.capacity,
        dimensions: gas.gridDimensions.toArray(),
        bounds: [...gas.bounds.min.toArray(), ...gas.bounds.max.toArray()],
        particles: system.liveParticleCount, renderScale: volume.dynamicTarget.resolutionScale, records });
    } finally {
      timer.dispose();
      restoreTrace();
      restores.reverse().forEach(restore => restore());
    }
  }
  // Compare the optimized diagnostic with its original geometric stencil on one frozen projected state.
  // This reference compilation/readback is excluded from transition timing.
  const projection = gas.pressureProjection;
  const stencil = projection.stencil;
  const referenceStencil = c => {
    const sum = float(0).toVar(), diagonal = float(0).toVar();
    for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
      const neighbor = c.add(projection.axis(axis).mul(sign));
      const face = sign < 0 ? c : c.add(projection.axis(axis));
      const weight = projection.open(face, axis).mul(projection.inside(neighbor).select(1, 2));
      diagonal.addAssign(weight);
      sum.addAssign(projection.pressureValid(neighbor).select(
        projection.pressure.element(projection.cell(neighbor)).mul(weight), float(0)));
    }
    return { sum, diagonal };
  };
  const samples = [];
  try {
    for (const compact of [true, false]) {
      projection.stencil = compact ? stencil : referenceStencil;
      projection.diagnosticKeys.delete(gas.velocityCurrent);
      projection.measure(renderer, gas.velocityCurrent, false);
      samples.push([...new Float32Array(await renderer.getArrayBufferAsync(projection.reduction.attribute))]);
    }
  } finally {
    projection.stencil = stencil;
    projection.diagnosticKeys.delete(gas.velocityCurrent);
  }
  if (samples.some(values => values.some(value => !Number.isFinite(value)))) {
    throw new Error('Pressure diagnostic comparison contains non-finite values.');
  }
  const diagnosticDifference = samples[0].map((value, i) => Math.abs(value - samples[1][i]));
  if (diagnosticDifference.some((difference, i) => difference > 1e-4 * (1 + Math.abs(samples[1][i])))) {
    throw new Error(`Compact pressure diagnostics differ from their reference: ${diagnosticDifference}`);
  }
  return { results, diagnosticDifference, convention: 'Forced same-support coarsening/refinement on a live RAF plume. '
    + 'Background preparation excludes policy hysteresis. Async compile/pipeline intervals overlap; do not sum them. '
    + 'Commit GPU includes the whole frame; quality/migration is separately labeled. No steady-state FPS claim.' };
}
