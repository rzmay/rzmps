---
outline: [2, 3]
---

# Live Profiling

Profiling answers three questions: how much work an effect is doing, where time is spent, and whether
an optimization changes its behavior. RZMPS exposes these observations through each component's
`benchmarks` collector, so application tools and the demo profiler can read the same public data.
For repeatable workload comparisons and published measurements, see [benchmarks](benchmarks.md).

## Concepts

### Component ownership and measurement scope

A particle system collects its emitters, modules, renderers, GPU simulation, and subsystems into one
benchmark tree. Subclasses inherit their base class metrics and add their own. Read a known component
directly, or inspect `system.benchmarks` for the attached tree. `componentNames()` supplies display
labels. Tree paths contain instance IDs, such as `modules/GasSimulation-12/grid/cellSize`; discover them
instead of hard-coding IDs. Shared components belong to their first attached collector owner.

Component timings describe that component's work. Renderer-wide metrics include ordinary scene
objects, not just particles. Shared renderer memory and timing must not be summed across systems as
if each system owned a separate copy.

### Current values versus collected history

A `snapshot()` reads current CPU-visible values without starting a collection session or synchronizing
the GPU. Getter-backed gauges are evaluated on demand. GPU-derived observations can lag behind the
current frame or remain `null` until an asynchronous observation completes.

A collection session retains bounded history after warmup. Reports include latest value, sample count,
minimum, maximum, mean, variance, P50, P95, P99, and slowest-one-percent mean. Missing measurements stay
`null`; they do not mean zero work. A stored lifecycle duration describes the latest event, not a cost
incurred on every subsequent frame that displays it.

### CPU submission, GPU execution, and overhead

Inline spans measure CPU time. A span around `renderer.compute()` includes submission and synchronous
setup, not GPU execution. Async spans can include waits and yielding. Nested spans overlap: adding
their durations or medians does not produce a meaningful total frame time.

Disabled spans do not read a clock. Active fluid collection additionally enables pressure diagnostics,
boundary reductions/readbacks, FLIP transfer reductions/readbacks, and more frequent gas occupancy
observations. Keep sessions bounded and compare against collection disabled before attributing
slowdowns to the solver. `pressureDiagnostics: true` enables pressure diagnostics independently.
Adaptive capacity/bounds observations also serve production behavior and continue without profiling.

## Benchmarking API

The [Benchmarks API](../api/classes/Benchmarks.md) documents all methods and options;
[BenchmarkMetricType](../api/enumerations/BenchmarkMetricType.md) defines the four metric types.

### Metric types

| Type | Purpose | Typical implementation |
| --- | --- | --- |
| Gauge | A current quantity, such as particle count, bytes, residual, or the last preparation duration. | `register(..., { type: BenchmarkMetricType.Gauge, get })` or `set(name, value)`. |
| Counter | Accumulated events, such as dispatches or allocation growth. Can reset at each frame boundary with `perFrame: true`. | Register `BenchmarkMetricType.Counter`, then call `increment(name, amount)`. |
| Span | Elapsed CPU time around an operation, in milliseconds. | `span(name, callback)`, `spanAsync(name, callback)`, or `begin(name)` and its returned end callback. |
| Derived | A value calculated from other metrics, such as used slots divided by allocated slots. | `derive(name, dependencies, calculate)`. Missing dependencies produce `null`. |

Registration can specify units, source, scope, sampling, and aggregation. `set()` implicitly creates a
gauge and `increment()` implicitly creates a counter, but explicit registration is useful for units
and frame-reset behavior. `record()` supplies an explicit observation. Aggregation is opt-in: choose
sum, maximum, or last-value aggregation when multiple observations should form one frame sample.
Otherwise repeated spans remain separate observations, rather than automatically becoming a frame total.

### Reading and collecting

```javascript
const values = system.benchmarks.snapshot();
console.log(values['system/particleCount']);
console.log(gas.benchmarks.snapshot()['grid/cellSize']);

system.benchmarks.start({ warmupMs: 1000, maxSamples: 600 });
// Continue the normal update/render loop during the measurement window.
const ongoing = system.benchmarks.report();
// Later:
const report = system.benchmarks.stop();
console.log(report.metrics['system/update'].p95);
```

`start()` on an attached child starts the owning root session. `report()` reads without stopping;
`stop()` ends collection. `maxSamples` bounds retained history per metric, while `totalCount` reports
all accepted samples. `ParticleSystem.update()` and `advanceFrames()` supply collection boundaries;
do not additionally call `frame()` on their tree. Standalone collectors need an explicit `frame()`.
Use `assert()` with [BenchmarkStatistic](../api/enumerations/BenchmarkStatistic.md) for thresholds on
reported distributions.

### Scene rendering and GPU timestamps

```javascript
import { profileRenderer } from '@rzmps/rzmps';

// Inside the existing animation loop, after updating the system:
profileRenderer(system.benchmarks, renderer, () => renderer.render(scene, camera), deltaSeconds * 1000);
```

Wrap the scene render once. Supply the wall-clock frame interval, not the simulation timestep.
[profileRenderer](../api/functions/profileRenderer.md) adds scene-wide draw counts, memory, CPU render
submission, and frame intervals without resetting Three.js statistics.

For supported WebGPU renderers, start with `gpuTiming: true` and explicitly call
`await system.benchmarks.resolveGPU(renderer)` after rendering, outside the critical animation path.
The renderer needs timestamp tracking and timestamp-query support. Resolve before stopping collection.
GPU timings describe renderer-wide compute/render work, not individual inline spans. Unsupported
measurements remain `null`; CPU waits are never substituted. Focused repository harnesses provide
per-dispatch attribution and interval unions when finer analysis is needed.

## Builtin benchmark tables

Names below are relative to the stated collector. Types describe the registered metric, even when a
gauge contains a count or duration. Times are milliseconds unless the description says otherwise.
GPU observations are the latest completed readback, not an implicit synchronous measurement. Some
metrics only exist after the corresponding operation runs.

### ParticleSystem

Read these on `system.benchmarks`. Attached subsystems retain their own component paths and counts.

| Name | Type | What it measures |
| --- | --- | --- |
| `system/particleCount` | Gauge | Current live particle population known to the system. |
| `system/capacity` | Gauge | Allocated GPU particle capacity, or CPU `maxParticles`. |
| `system/allocatedSlots`, `system/usedSlots` | Gauge | GPU reserved slots and latest active-slot count; zero on CPU. |
| `system/slotUtilization` | Derived | Used / allocated GPU slots, or zero when none are allocated. |
| `system/childrenCount` | Gauge | Rendered children across this system's renderers. |
| `system/emitterCount`, `system/moduleCount`, `system/rendererCount` | Gauge | Attached components; module count includes dependents. |
| `system/gpuActive` | Gauge | Whether GPU processing is active: 1 or 0. |
| `system/spawnCount`, `system/deathCount` | Counter, per frame | Observed CPU-side spawn/death events; native GPU allocation observations are separate below. |
| `system/update` | Span | CPU time in a public system update/advance call. |

### Module

All modules own a collector. Gas and FLIP inherit these metrics in addition to the fluid metrics below.

| Name | Type | What it measures |
| --- | --- | --- |
| `update` | Span | CPU particle modification, including tag/condition selection. |
| `compute` | Span | CPU submission of the module's `computeGPU` operation. |
| `resourcePreparation` | Span, async | Module resource preparation during system `prepare()`, including waits. |

### Emitter

| Name | Type | What it measures |
| --- | --- | --- |
| `update` | Span | CPU emission work for an emitter instance. |
| `spawnCount` | Counter | Particles produced through the CPU emission path; cumulative unless explicitly reset. |

### SpatialEffect

| Name | Type | What it measures |
| --- | --- | --- |
| `update` | Span | CPU particle filtering and modification by the spatial effect. Gas-grid sampling is attributed to the gas module instead. |

### Renderer

All particle renderers inherit these metrics. Sprite, mesh, trail, and volume renderers use this common
set; there is no isolated raymarch GPU timer in `VolumeRenderer`'s inline collector.

| Name | Type | What it measures |
| --- | --- | --- |
| `visibleInstances` | Gauge | Renderer-visible instance count. |
| `childrenCount` | Gauge | Rendered child-particle count. |
| `update` | Span | CPU renderer-update work. |
| `submissionTime` | Span | CPU render submission work. |

### VolumeRenderer

| Name | Type | What it measures |
| --- | --- | --- |
| `occupancyBuild` | Span | CPU submission of conservative empty-space occupancy construction; unchanged fields reuse it. |
| `densityNoiseCache` | Span | CPU submission of one-time base-noise tile initialization; prepared or disabled caches submit no GPU work. |

These spans measure submission, not isolated GPU execution. Use GPU benchmark interval attribution
to compare raymarch, occupancy and mask-cache execution costs.

### LightRenderer

| Name | Type | What it measures |
| --- | --- | --- |
| `activeLights` | Gauge | Lights currently in use, excluding unused pooled lights. |
| `allocatedLights` | Gauge | Total allocated light objects, including pooled ones. |

### AudioRenderer

| Name | Type | What it measures |
| --- | --- | --- |
| `playingClips` | Gauge | Currently playing audio, including event cues. |

### DecalRenderer

Persistent decals can outlive their source particles, so `activeDecals` is not a live particle count.

| Name | Type | What it measures |
| --- | --- | --- |
| `activeDecals` | Gauge | Persistent live decal instances. |
| `batchCount`, `reservedSlots` | Gauge | Allocated decal batches and reserved instance slots. |
| `liveGeometryVertices`, `reservedGeometryVertices` | Gauge | Used and reserved geometry vertices. |
| `batchGrowths`, `batchRepacks` | Gauge | Latest batch diagnostics' cumulative growth/repack counts. |
| `geometryBytes`, `instanceTextureBytes` | Gauge | Geometry and instance-texture storage bytes. |
| `hitProjection` | Span | CPU projection/raycast work to locate a decal hit. |
| `geometryGeneration`, `receiverProjection` | Span | CPU decal geometry creation and receiver projection. |
| `batchUpdate` | Span | CPU insertion/update of batched decal data. |

### FluidSimulation

| Name | Type | What it measures |
| --- | --- | --- |
| `grid/width`, `grid/height`, `grid/depth` | Gauge | Logical cell dimensions. |
| `grid/cellSize` | Gauge | World-space cell width. |
| `fluidSubsteps` | Gauge | Selected fluid substep count. |
| `requestedDt`, `effectiveSolverDt` | Gauge | Requested interval and CFL-limited solver interval, in seconds. |
| `pressureResidual` | Gauge | Latest pressure residual diagnostic. |
| `maxDivergenceBeforeProjection`, `meanDivergenceBeforeProjection` | Gauge | Divergence before pressure projection. |
| `maxDivergenceAfterProjection`, `meanDivergenceAfterProjection` | Gauge | Divergence remaining after projection. |
| `pressureIterations` | Gauge | Latest reported pressure iteration count. |
| `maxVelocity`, `nonFiniteSamples` | Gauge | Reported maximum speed and number of non-finite diagnostic samples. |
| `boundaryCells`, `partiallyOpenFaces`, `fullyBlockedFaces` | Gauge | Counts from diagnostic boundary reductions. |
| `boundaryUpdate` | Span | CPU submission of boundary-field updates. |
| `boundaryVolumeSource` | Span | CPU submission of fractional moving-volume demand and its snapshot commit. |
| `boundaryPipelineCompilation` | Span, async | Boundary program compilation, including waits. |
| `pressureTopology`, `pressureSweeps`, `pressureMultigrid` | Span | CPU submission/setup of pressure topology, iterative sweeps, or multigrid. |
| `boundsReadbackMs` | Gauge | Latest asynchronous bounds observation duration. |

### GasSimulation

| Name | Type | What it measures |
| --- | --- | --- |
| `allocatedBricks` | Gauge | Resident pool capacity, **not** occupied-brick count. |
| `activeBricks` | Gauge | Latest observed resident-brick count. |
| `allocatedBytes`, `peakAllocatedBytes` | Gauge | Current storage bytes and peak observed allocation. |
| `growthEvents` | Counter | Storage growth events. |
| `sourceSpatialIndex` | Span | CPU source spatial-index rebuild submission. |
| `sourceMomentGather` | Span | CPU source moment gathering submission. |
| `movingBoundaryState` | Span | CPU submission of displaced-gas handoff and uncovered-cell velocity initialization. |
| `scalarSourceInitialization` | Span | CPU source-aware initializer submission. |
| `scalarSourceInjection`, `velocitySourceInjection` | Span | CPU source scalar/velocity deposition submission. |
| `advectionForces` | Span | CPU velocity transport/force submission. |
| `scalarAdvectionDiffusionDecay` | Span | CPU scalar transport, diffusion, and decay submission. |
| `curl`, `vorticity` | Span | CPU curl/confinement submission. |
| `scalarGasModules` | Span | CPU custom gas-module submission. |
| `solidScalarConstraints` | Span | CPU solid-cell scalar constraint submission. |
| `spatialEffects:permanent`, `spatialEffects:transient` | Span | CPU spatial-effect submission in each phase. |
| `brickActivation`, `boundary` | Span | CPU sparse activation and boundary classification work. |
| `pressureSolve`, `volumeFieldUpdate` | Span | CPU pressure solve and exported volume-field submission. |
| `transportPipelinePreparation` | Span, async | Transport-program preparation, including waits. |
| `qualityDirectoryAllocation`, `pressureResourceCreation`, `boundsRemap` | Span | CPU quality-directory allocation, pressure resource setup, or remap submission. |
| `qualityPreparationMs`, `logicalResizeSubmissionMs` | Gauge | Latest quality preparation or logical resize submission duration. |
| `qualityCapacityShortfall` | Gauge | Last reported resident-capacity deficit for quality preparation. |

### FLIPSimulation

| Name | Type | What it measures |
| --- | --- | --- |
| `residentCapacity`, `allocatedCells` | Gauge | Resident page capacity and allocated backing cells. |
| `residentPages`, `requestedPages`, `deniedPages`, `activePages` | Gauge | Latest observed sparse residency, demand, denial, and active dispatch counts. |
| `particleSpatialIndex`, `brickActivation` | Span | CPU particle-index and sparse work-grid rebuild submission. |
| `particleToGrid`, `gridForces`, `pressureSolve`, `gridToParticle` | Span | CPU P2G, force, pressure, and G2P submission. |
| `separation`, `particleCollision` | Span | CPU particle separation and moving-wall collision submission. Some collision/integration work is fused elsewhere. |
| `qualityPreparationMs`, `capacityStoragePreparationMs` | Gauge | Latest preparation durations. |
| `qualityPreparationFailures` | Counter | Failed quality preparation attempts. |
| `initialQualityReference`, `initialQualityCellWidth` | Gauge | Selected startup quality reference and world-space cell width. |
| `markerCount` | Gauge | Particle count included in the latest transfer diagnostic reduction. |
| `kineticEnergyBeforeTransfer`, `kineticEnergyAfterTransfer` | Gauge | Total particle kinetic energy around transfer. |
| `meanVelocityBeforeTransfer`, `meanVelocityAfterTransfer` | Gauge | Magnitude of the mean velocity vector, not mean particle speed. |
| `velocityVarianceBeforeTransfer`, `velocityVarianceAfterTransfer` | Gauge | Velocity variance around transfer. |

### SurfaceRenderer

Rendering itself is measured through the scene render path, not the surface extraction span.

| Name | Type | What it measures |
| --- | --- | --- |
| `triangleCount`, `vertexCount` | Gauge | Generated surface triangles and vertices. |
| `clippedParticles`, `activeBricks` | Gauge | Clipped reconstruction particles and active surface bricks. |
| `overflowedBricks`, `overflowedTriangles` | Gauge | Surface brick/triangle overflow diagnostics. |
| `particleSpatialIndex`, `anisotropy` | Span | CPU surface-query index rebuild and anisotropic kernel submission. |
| `surfaceBrickActivation`, `fieldReconstruction` | Span | CPU surface brick activation and field reconstruction submission. |
| `surfaceVorticity`, `fieldFiltering` | Span | CPU vorticity and field-filtering submission. |
| `surfaceExtraction`, `surfaceSmoothing`, `meshUpdate` | Span | CPU extraction, smoothing, and mesh/attribute update submission. |

### LightingGrid

This is a standalone collector, not automatically attached to `VolumeRenderer`. Collect and call
`frame()` on it separately. Its public `statistics` provide additional workload context.

| Name | Type | What it measures |
| --- | --- | --- |
| `injection` | Span | CPU light injection submission. |
| `angularTransfer` | Span | CPU directional-radiance transfer submission. |
| `propagation` | Span | CPU radiance propagation/merge submission. |
| `isotropic` | Span | CPU isotropic radiance-field submission. |
| `scattering`, `scatteringMerge` | Span | CPU scattering and result merge submission. |

### GPU simulation

These metrics appear under `gpu/` in the root collector. Storage-specific child collectors can add
further metrics under `gpu/buffers/…`. This is not a complete inventory of total GPU memory ownership.

| Name | Type | What it measures |
| --- | --- | --- |
| `allocatedSlots`, `usedSlots`, `slotUtilization` | Gauge / Derived | Reserved and used particle slots; utilization is derived as used / reserved. |
| `allocatedBytes`, `bufferCount` | Gauge | Main packed float/uint particle buffer bytes and buffer count. |
| `uploadBytes` | Gauge | Queued CPU upload bytes reported by particle storage. |
| `nativeSpawnCount`, `nativeDeathCount` | Gauge | Latest native allocation successes and recycled deaths. |
| `readbackBytes`, `readbackLatency` | Gauge | Selective readback bytes and latency in milliseconds. |
| `pipelineBuilds`, `resourceBuilds`, `parameterUploads` | Gauge | Recorded program/resource rebuild and parameter upload counts. |
| `dispatchCount` | Counter, per frame | Compute dispatches submitted during this simulation's work. |
| `capacityEstimatedPopulation`, `capacityPendingSlots` | Gauge | Estimated demand and pending particle capacity. |
| `capacityAllocationMs`, `capacityPreparationMs`, `capacityMigrationMs`, `capacitySwapMs` | Gauge | Latest capacity allocation, preparation, migration submission, and swap durations. |

### Particle buffer storage

The GPU simulation attaches its current particle buffer collector beneath `gpu/buffers/…`.

| Name | Type | What it measures |
| --- | --- | --- |
| `uploadBytes` | Counter | Cumulative bytes uploaded through that particle buffer object. |

### ThreeCollisionBackend

Collision backends own collectors; inspect the backend directly unless explicitly attached to a
collection tree.


| Name | Type | What it measures |
| --- | --- | --- |
| `dynamicOctreeBuild` | Span | CPU construction of the dynamic collision octree. |
| `dynamicOctreeRefit` | Span | CPU refit of the existing dynamic octree. |

### ThreeGPUCollisionBackend

| Name | Type | What it measures |
| --- | --- | --- |
| `objects`, `uniqueGeometries` | Gauge | Tracked collider objects and distinct geometries. |
| `fullBuilds`, `transformUpdates` | Gauge | Recorded full BVH builds and transform updates. |
| `geometryRefits`, `topologyRebuilds` | Gauge | Recorded geometry refits and topology rebuilds. |
| `uploadBytes` | Gauge | Bytes reported by collision resource uploads. |

### Shared compute preparation

Owners passing their collector to the compute preparation helper expose these additional diagnostic
gauges. `<family>` is the compute node name. These are preparation observations, not GPU execution timers.

| Name | Type | What it measures |
| --- | --- | --- |
| `preparation/active/<family>` | Gauge | Whether preparation for the named compute family is active: 1 or 0. |
| `preparation/submissionMs/<family>` | Gauge | Latest compilation request's synchronous submission duration; excludes later async graph building. |
| `preparation/compileWallMs/<family>` | Gauge | Latest async compilation wall duration, including waits. |
| `preparationActiveCompilers` | Gauge | Recorded in-flight preparation count. |
| `preparationLastBuildAt` | Gauge | Internal diagnostic clock timestamp for the latest preparation submission; not an elapsed duration. |

### Scene renderer measurements

These appear under `renderer/` on the system collector. Memory providers use Three.js statistics;
render callback measurements require `profileRenderer`, and GPU timestamps require `resolveGPU`.

| Name | Type | What it measures |
| --- | --- | --- |
| `geometryCount`, `textureCount`, `allocatedBytes` | Gauge | Scene-wide geometry, texture, and supported memory statistics. |
| `dispatchCount` | Counter | Renderer-lifetime compute dispatch count. |
| `drawCount` | Gauge | Draw-call delta across the profiled scene render callback. |
| `cpuRenderTime` | Span | CPU render callback duration; async rendering needs application-level async timing. |
| `frameTime` | Span | Supplied wall-clock frame interval. |
| `timestampReadbackTime` | Span | CPU wait for timestamp resolution. |
| `gpuComputeTime`, `gpuRenderTime` | Span, GPU | Renderer-wide timestamp measurements, or `null` when unavailable. |

## Custom module examples

Use semantic names and units, cheap getters, and no GPU synchronization inside metric providers.
The following independent examples use CPU module callbacks. They observe CPU work; recording a metric
in a GPU graph-building callback does not execute that recording once per GPU particle.

### Gauge: latest particle speed

```javascript
import { Module, BenchmarkMetricType } from '@rzmps/rzmps';

let lastSpeed = 0;
const speedObserver = new Module(particle => {
  lastSpeed = particle.velocity.length() * particle.speed;
});
speedObserver.benchmarks.register('lastParticleSpeed', {
  type: BenchmarkMetricType.Gauge,
  unit: 'units/s',
  get: () => lastSpeed,
});
```

This measures the last processed particle, not the population average. For a stored observation instead
of a getter, call `speedObserver.benchmarks.set('lastParticleSpeed', value)`.

### Counter: particles processed this frame

```javascript
import { Module, BenchmarkMetricType } from '@rzmps/rzmps';

const visitObserver = new Module((particle, deltaTime, { module }) => {
  module.benchmarks.increment('processedParticles');
});
visitObserver.benchmarks.register('processedParticles', {
  type: BenchmarkMetricType.Counter,
  unit: 'count',
  perFrame: true,
});
```

The system samples and resets this counter at its collection boundary. Omit `perFrame` for a cumulative
counter. Counter values can still be updated when history collection is disabled.

### Span: applying a force

```javascript
import { Module } from '@rzmps/rzmps';

const gravity = new Module((particle, deltaTime, { module }) => {
  module.benchmarks.span('applyGravity', () => {
    particle.velocity.y -= 9.81 * deltaTime;
  });
});
```

Each callback produces one span observation while collecting. For a per-frame total, register the
span with `BenchmarkMetricType.Span` and `BenchmarkAggregation.Sum`. Use `spanAsync()` for an async
preparation operation, not an async per-particle modification callback.

### Derived: fraction above a speed threshold

```javascript
import { Module, BenchmarkMetricType } from '@rzmps/rzmps';

const speedDistribution = new Module((particle, deltaTime, { module }) => {
  module.benchmarks.increment('visited');
  if (particle.velocity.length() * particle.speed > 5) module.benchmarks.increment('fast');
});
for (const name of ['visited', 'fast']) {
  speedDistribution.benchmarks.register(name, {
    type: BenchmarkMetricType.Counter,
    unit: 'count',
    perFrame: true,
  });
}
speedDistribution.benchmarks.derive('fastFraction', ['fast', 'visited'], values =>
  values.visited > 0 ? values.fast / values.visited : 0,
);
```

Read `fastFraction` from the collected report for each frame. A snapshot taken after the frame reset
sees reset counters; the report retains the sampled fraction. Avoid absolute clock breadcrumbs,
duplicated configuration values, and placeholder timings: record an actual observation or leave an
unavailable measurement absent.
