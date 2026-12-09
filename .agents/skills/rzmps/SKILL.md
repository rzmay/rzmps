---
name: rzmps
description: Build and debug Three.js particle systems and VFX in RZMPS using emitters, modules, renderers, and WebGL/WebGPU canvas previews.
---

<!-- Generated from apps/docs/guides/ai-coding-assistants.md. Do not edit. -->

Inspect the installed package version and public exports before using a feature. In this repository, use the current branch's TypeScript source. Prefer existing emitters, modules, renderers, and spatial effects before adding custom behavior.

Read [getting started](references/getting-started.md) for scene ownership and updates, [concepts](references/concepts.md) for lifecycle, priority, tags, spatial collections, and subsystem composition, and [GPU processing](references/gpu-processing.md) before implementing TSL callbacks, readback, collision, or spatial-grid behavior. Search the [generated API](references/api.md) for signatures.

Reuse a canonical factory from `examples/presets/`; inspect [example explanations](references/examples.md) for its configuration rationale. Preserve the default factory and `factory.metadata` contracts. Add balanced documentation source regions and explain each layer through its visual or audible purpose. Organize the walkthrough around design decisions, using named easing functions/keyframes and readable code; keep benchmark findings in tooling documentation. See [Writing Example Guides](https://github.com/rzmay/rzmps/blob/HEAD/apps/docs/README.md#writing-example-guides). Then run `npm run generate --workspace @rzmps/docs` and `npm run scripts check:docs`.

Check the selected renderer and custom material compatibility using [compatibility](references/compatibility.md). Build packages, run `npm run preview -- --example <id> --backend webgl`, and inspect the contact sheet and metadata. Repeat with webgpu when relevant; report unavailable backends explicitly. Adjust warmup, interval, or scene to capture the actual event. Technical success alone does not establish visual quality.

Update root systems once; parents own subsystem timing. Follow Module, Renderer, Emitter, and SpatialEffect CPU/GPU extension hooks and priority semantics. Do not treat WebGPU rendering as proof of GPU simulation; check component support and `isGPUProcessingActive`. Use features present in the installed version and current branch. Reference files are generated from human documentation; edit their canonical source instead.

For application integration, read the "Integrating With Applications" guide in [concepts](references/concepts.md) before writing glue code: use `emitRecords` for one particle per data record and `particle.data` (typed through `ParticleSystem<Data>`) rather than particle order or storage indices; `seed` and `system.random()` for reproducible runs; `prepare(renderer)` for WebGL or WebGPU warmup after loading textures; polling `ended` and `liveParticleCount` for completion; and `destroy()` plus `ownsGeometry` for cleanup. Prefer `SpatialShape` over meshes for spheres, boxes and capsules.

Repository preview scripts and `examples/` are checkout tools. In a consumer project, adapt an example to its existing rendering loop or use a repository checkout for previews; do not assume consumers have repository npm scripts. Read the [installation guidance](references/installation.md) before installing the skill or changing agent configuration.
