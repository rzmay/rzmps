# First Module

Modules change particle values over time. A custom module receives the live
particle, the frame delta, and a shared execution context.

```ts
import { Module } from "@rzmps/rzmps";

const riseAndFade = new Module((particle, deltaTime) => {
  particle.velocity.y += 0.5 * deltaTime;
  particle.alpha *= 1 - particle.time;
});
```

Attach it to a system with the rest of your modules:

```ts
const particles = new ParticleSystem({
  emitters,
  modules: [riseAndFade],
  renderers,
});
```

Use `condition` when only some particles should be affected:

```ts
const sparksOnly = new Module((particle) => {
  particle.scale.multiplyScalar(1.2);
}, {
  condition: (particle) => particle.tags?.includes("spark") ?? false,
});
```

The exported `ModuleCondition` type receives the same arguments as `ModuleUpdate`:
`(particle, deltaTime, context)`, and returns a boolean. The context exposes the owning `system`,
`deltaTime`, a read-only `events` batch, and the optional managed `octree`. Preparation, conditions,
and particle callbacks share one context for the execution. Conditions run after alive and tag
filtering. Callbacks can omit arguments they do not need. On GPU, `ModuleGPUCondition` matches
`ModuleGPUUpdate`'s arguments and returns a TSL boolean node; its context exposes the managed
`spatialGrid` and native event batch.

This major release replaces the former `(particle, deltaTime, system?, octree?)` signature.
Move system and spatial queries into the context; class preparation now receives `prepare(context)`.
There is one callback path for both function-defined and class-based modules.

Declare `events` and optionally `eventScope` in module options to receive subscribed events. Modules default to
`'local'`; use `'parent'` for the immediate parent only, or an array such as `['local', 'parent']` to combine origins.
The batch is frozen before preparation and stays the same through conditions and particle updates.
Events emitted during those callbacks remain pending until a subsequent execution. Use the preparation
hook to interpret a batch once when the result can be shared across particles.

For performance-sensitive modules, avoid allocating objects inside the per
particle callback. Reuse vectors and colors outside the callback when possible.

A plain Module defaults to permanent priority. The example's velocity increment accumulates over time; multiplying by
delta seconds makes 0.5 an acceleration rather than an amount per frame. Its alpha multiplication also accumulates. For
a fade defined entirely by normalized age, prefer ColorOverLifetime or set `priority: Module.Priority.Transient` so the
fade is reapplied to cached base alpha each frame.

Use `Module.Priority.PreMovementTransient` when a temporary velocity adjustment must affect this frame's integration.
Render-time transient modules run after movement. See [module priority](module-priority.md) before combining several
modules that assign the same property.

## Particle Initialization

Use `initializeParticle(particle, context)` to establish state once after emitter attributes are
assigned, before the first simulation/render and before external spawn listeners. Hooks follow
configured module order and tag filters, independently of update priority and update conditions.
They run for ordinary and subsystem births. Initialization is distinct from subscribed events.
Both hooks default to `undefined`; modules without an initializer do no birth-hook work.
CPU-only initializers require CPU processing unless `initializeParticleGPU` is also provided.

```ts
const birthMass = new Module(() => {}, {
  initializeParticle(particle, context) {
    particle.mass = context.event ? 2 : 1;
  },
  initializeParticleGPU(particle, context) {
    particle.mass.assign(context.event ? 2 : 1);
  },
  modifyGPU() {},
});
```

The CPU context exposes `system`, optional `source` and the original triggering `event`.
The GPU context provides node-compatible source attributes and event snapshots; native hooks
execute inline in the emission kernel without readback. A CPU-only initializer requires a GPU
implementation before native GPU simulation is supported. Class-based modules can override the
same methods. GPU hook JavaScript constructs a compute graph, so use TSL operations for
per-particle branches and mutations.

`sourceToWorld` interprets source/event simulation coordinates. `birthToWorld` interprets the
newborn attributes at initialization, including Source-space births that will subsequently be
resolved through their source frame. Hooks that calculate world-space coordinates should use
these supplied frames. See [material copying](material-copying.md) for a built-in initializer.

## System Update Hooks

`prepare(context)` can also run effect-level scheduling once per simulation step, even when a module does
not modify individual particles. Supply an empty CPU callback and `modifyGPU() {}` to keep both backends supported,
then put the shared scheduling work in `prepare(context)`. Read `context.system` and `context.deltaTime` there. Call
`super.prepare(context)` to preserve the base preparation behavior.
Function-defined modules can supply the same hook as an option:

```ts
const scheduler = new Module(() => {}, {
  prepare({ system, deltaTime }) {
    // Advance application scheduling on the simulation clock.
    advanceSchedule(system, deltaTime);
  },
  modifyGPU() {},
});
```

This follows the system's pause state, simulation speed and fixed-step advancement.

[Acid](../examples/acid.md) uses this pattern to schedule independent bubble events from persistent decal sources.
Its per-particle callbacks intentionally do nothing. The demo factory returns a ParticleSystem, so this hook lets it
keep scheduling on the system's clock without owning an animation loop. Applications with their own animation loop
can instead schedule events there before calling the root system's update().

CPU preparation, conditions, and particle callbacks also receive `context.module`, the owning module.
Use it from arrow functions instead of relying on a `this` binding. The context object is frozen;
its module reference points to the live module, and `context.octree` stays live when preparation
creates the managed tree.

## Managed Octree

Particle-to-particle comparisons should use a managed `ParticleOctree` instead of scanning the
whole particle array for every particle. Enable it in the module options; RZMPS rebuilds it and
exposes it through `context.octree` in preparation, conditions, and particle callbacks.

```ts
const crowdDrag = new Module(
  (particle, deltaTime, { octree }) => {
    const nearbyCount = octree
      .particlesInRadius(particle.position, 2)
      .filter((neighbor) => neighbor !== particle)
      .length;
    const damping = Math.max(0, 1 - nearbyCount * 0.02 * deltaTime);
    particle.velocity.multiplyScalar(damping);
  },
  {
    useOctree: true,
    octreeOptions: {
      maxDepth: 6,
      particlesPerLeaf: 8,
    },
  },
);
```

The octree owns its default aggregator, which returns an empty object for every node.
Supply `octreeAggregator` when a module needs custom aggregate data, such as a count or average velocity.

The octree prunes nodes outside the query sphere, then returns the particles that pass exact
distance checks in the remaining leaves. Custom aggregate data remains useful when an
approximation such as average position or velocity is cheaper than collecting every matching
particle; see
[particle spatial acceleration](particle-octree.md).

For reusable behavior, extend Module and pass your per-particle callback and options to `super`. Override
`prepare(context)` when expensive shared work should happen once per frame; call `super.prepare` if using
automatic spatial-effect collection. Put resource cleanup in `cleanup()`. Dependencies in `dependents` participate in
normal priority sorting rather than forcing an independent update loop.

Built-in modules already cover forces, noise, scale, rotation, depth, color, and collision. Reuse those when their
semantics match the effect. Custom callbacks are most useful for application-specific logic, and should mutate the
particle provided rather than storing a shared mutable vector in multiple particles.

The callback above is CPU-only. Continue with [First GPU Module](first-gpu-module.md) to add the
equivalent TSL operation, then use [GPU processing](gpu-processing.md) as the reference for managed
spatial queries, invalidation, and testing requirements.

## Optional profiling

Modules expose `benchmarks` for custom CPU spans, gauges (`set`), counters (`increment`), provider-backed metrics
(`register`), and derived metrics (`derive`). Collection is disabled by default; current-value providers remain readable.

```ts
import { BenchmarkMetricType } from '@rzmps/rzmps';

const module = new Module((particle, deltaTime, { module }) => {
  module.benchmarks.span('customWork', () => applyCustomForce(particle, deltaTime));
});
module.benchmarks.register('residual', { type: BenchmarkMetricType.Gauge, get: () => solver.residual });

// After adding the module, collect while running your normal update/render loop:
system.benchmarks.start({ warmupMs: 500, maxSamples: 4096 });
// ...run updates...
const current = system.benchmarks.snapshot();
const report = system.benchmarks.stop();
```

Reports use stable component IDs and include sample counts, min/max, mean, population variance, and p50/p95/p99.
`maxSamples` bounds retained history per metric; distributions describe retained samples, while `totalCount` counts
all accepted samples. Removed components retain history with a `null` current value. Shared components contribute
through their first attached owner. Use `spanAsync` for asynchronous CPU work and `assert([{ metric, statistic, max }])`
for performance or correctness checks. Register explicit `sum`, `max`, or `last` aggregation when needed; overlapping
spans are separate samples by default. Public system updates sample providers and reset `perFrame` counters once
per call; standalone collectors use `frame()`.

For render profiling, import `profileRenderer` from `@rzmps/rzmps` and wrap your existing scene render once:
`profileRenderer(system.benchmarks, renderer, () => renderer.render(scene, camera), frameTimeMs)`.
Pass the wall-clock frame interval, not the simulation timestep. Its `renderer/*` measurements describe the whole
scene, including unrelated objects. They use Three.js's statistics without resetting `info` or changing `autoReset`;
reports identify renderer-wide values through `scope` and `source`.

Actual GPU timing requires `{ gpuTiming: true }`, a common Three.js renderer configured with `trackTimestamp: true`,
and an explicit `await system.benchmarks.resolveGPU(renderer)` after rendering, once per shared renderer.
Unsupported timings, including classic `WebGLRenderer` GPU timing, are `null`. CPU submission and timestamp-readback
waits remain separate from GPU execution. Ordinary collection requests no timestamp readbacks. GPU allocation metrics
cover main particle buffers; upload bytes count queued CPU uploads. Spawn/death counts cover observed events, with
latest native allocation diagnostics exposed separately as `gpu/nativeSpawnCount` and `gpu/nativeDeathCount`.

Benchmark options use exported enum members, such as `BenchmarkMetricType.Gauge`, `BenchmarkDomain.CPU`,
`BenchmarkAggregation.Sum`, `BenchmarkScope.Component`, `BenchmarkSampling.Frame` and `BenchmarkStatistic.P95`.
The enum values retain their existing serialized strings.

See [live profiling](profiling.md) for builtin fluid metrics, collection overhead, and GPU timing conventions.
