# Integrating With Applications

This guide collects the decisions an application makes around a particle system rather than inside one:
attaching application data to particles, reproducing a run, preparing before the first visible frame,
knowing when an effect has finished, and releasing what it allocated. Each section links to the API
reference for the full contract.

## Particles from application records

A visualization often has one particle per record: a point per sample, a spark per hit, a marker per
event. `emitRecords` emits one particle per record through an emitter's ordinary birth path, so the
emitter's shape, initial values and module initializers still apply, and then lets you assign the
record-specific attributes:

```ts
type Hit = { position: THREE.Vector3; energy: number; id: string };

const hits = new ParticleSystem<Hit>({
  emitters: [new Emitter({ rate: 0, initialValues: { lifetime: 1.5, scale: 0.1 } })],
  renderers: [new SpriteRenderer()],
});

const particles = hits.emitRecords(newHits, (particle, hit) => {
  particle.position.copy(hit.position);
  particle.color.setHSL(0.1 - hit.energy * 0.1, 1, 0.5);
  particle.data = hit;
});
```

The returned array is aligned with the input. An entry is `undefined` when the capacity policy rejected
that birth; with `MaxCulling.New`, records beyond `maxParticles` are dropped. Nothing persists after the
call: there is no source to remove and no per-frame work. Pass `{ emitter }` to use an emitter other than
the system's first; it need not be attached to the system.

Store anything you need later on `particle.data`. Particle order and storage indices are not identities:
they change as particles die and slots are reused. The system's `Data` type parameter types `data` in
`particles`, `onSpawn`, `onDeath`, module callbacks and initializers; it is a compile-time annotation and
does not validate values.

When the GPU owns emission, `emitRecords` initializes births on the CPU and the GPU claims them during the
next simulation step. Births beyond free GPU capacity are dropped then, and only GPU particle attributes
reach the GPU; `particle.data` stays on the CPU.

For births that follow a live object over time, such as smoke from a moving vehicle, register an
[emission source](emission-sources-events.md#registering-and-updating-sources) instead. A source persists
until you dispose it, including after its bursts, and costs work every frame while it lives.

## Reproducible runs

Give a system a `seed` to make its stochastic choices repeatable:

```ts
const system = new ParticleSystem({ seed: 'level-3-explosion', emitters, modules, renderers });
```

With the same seed, the same configuration and the same sequence of `update` or `advanceFrames` time
steps, a fresh system replays the same births, sampled initial values, emission-shape positions, tag
choices and noise. `reset()` restarts the stream, so the run replays from the beginning; `clear()` removes
particles but continues the stream. Assigning `system.seed` reseeds immediately. Unseeded subsystems draw
from their parent's stream, so seeding the root covers the whole tree.

Custom modules and initializers should call `system.random()` rather than `Math.random()` to take part:

```ts
new Module({
  initializeParticle: (particle, { system }) => { particle.data.phase = system.random() * Math.PI * 2; },
});
```

The guarantees differ by backend:

- **CPU simulation** replays bitwise on the same JavaScript engine.
- **GPU simulation** with a seed replays the same set of particles: the same births at the same times with
  the same sampled values. GPU slot order depends on concurrent allocation, so the order of particles in
  buffers, and any GPU module range that hashes by slot, can vary between runs.
- **CPU and GPU runs** of one effect are not bitwise equal to each other; they use different random
  generators and floating-point paths.

Without a seed, behavior is unchanged: CPU sampling uses `Math.random`, and the GPU hashes particle slots.
External inputs such as frame time, camera position for LOD, or physics engines remain the application's
responsibility; feed fixed time steps when comparing runs.

## Preparing before the first frame

`prepare` allocates and compiles resources without emitting, advancing time or dispatching simulation, so
the first visible frame does not pay for them. It works with either renderer:

```ts
await renderer.init(); // WebGPURenderer only
scene.add(system);
await system.prepare(renderer, camera);
```

With a `WebGPURenderer` it prepares GPU simulation programs, module resources and renderer pipelines; see
[non-advancing resource preparation](gpu-processing.md#non-advancing-resource-preparation). With a
`WebGLRenderer` it compiles the materials of the system's renderer objects, including subsystems, and
uploads textures whose images have loaded. The camera selects WebGL program variants and defaults to the
scene camera of the last update.

A system that updates before it is first rendered, or before `prepare`, does not yet know which renderer
will draw it, so that first render shows no particles; the next render does, without another update. When
particles must appear in the very first frame, call `prepare(renderer, camera)` before the first update, or
render once before advancing.

Preparation does not load assets. A renderer given a texture URL starts loading it when constructed, and
that image may still be in flight during `prepare`. To have textures ready, load them first and pass the
loaded textures:

```ts
const texture = await new THREE.TextureLoader().loadAsync(Textures.SoftCircle);
const sprites = new SpriteRenderer({ texture });
```

`Textures.Default` is a solid square, `Textures.SoftCircle` (also exported as `Textures.Simple`) is a
round sprite whose alpha falls off smoothly, and `Textures.Circle` is a hard-edged disc.

## Knowing when an effect has finished

There is no completion event; poll the state that matters to you after each update:

- `system.ended` becomes true when a nonlooping duration ends or `stop()` is called. Particles already alive
  continue.
- `system.liveParticleCount` counts living particles. Under GPU simulation it comes from an asynchronous
  readback and can lag the GPU by a frame or more, so wait for zero on consecutive updates if timing matters.
- `endBehavior: EndBehavior.Destroy` destroys the system once it has ended and its particles are gone;
  `EndBehavior.DestroyImmediate` destroys it as soon as it ends. Either dispatches the `destroyed` event.

To keep the final frame on screen, use `EndBehavior.None` and call `pause()` when your condition holds;
destroying removes the renderers from the scene.

## Releasing resources

`system.destroy()` releases what the system created: GPU buffers, renderer geometry and materials,
textures a renderer loaded from a URL, and emitter sampling data. The rule throughout is that a component
disposes what it created and leaves what you passed in:

- **Emission shapes** dispose geometry the library created (the default sphere and factory shapes such as
  `EmissionShape.Box`). Geometry you pass is yours; set `ownsGeometry: true` to transfer it.
- **Spatial effects** follow the same rule with `ownsGeometry`. Effects are application objects: they live
  in the scene, outlive any one system, and are released by calling `effect.dispose()`.
- **Renderers** dispose textures and materials they created. A texture or material you pass is yours.

## Intended extension points

Custom modules, initializers and spatial effects are the intended way to add behavior; the built-ins use
the same APIs. Moving an emitter or a system by setting its transform from application code is also
intended, as is attaching application data through `particle.data`.

`ParticleSystem.Settings` and the static options on components are process-wide runtime configuration.
Reading or assigning them is supported, but referencing a component in configuration includes its code in
your bundle; bundlers remove only components your application never imports.
