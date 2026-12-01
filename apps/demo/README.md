# 🧅 RZMPS Demo

Interactive browser demo for
[RZMPS](https://www.npmjs.com/package/@rzmps/rzmps), a modular particle system for
[Three.js](https://threejs.org/).

| Resource | Link |
| --- | --- |
| Live demo | [rzmps.rzmay.com](https://rzmps.rzmay.com) |
| npm package | [npmjs.com/package/@rzmps/rzmps](https://www.npmjs.com/package/@rzmps/rzmps) |
| GitHub repo | [github.com/rzmay/rzmps](https://github.com/rzmay/rzmps) |

This app is the development playground and showcase for the RZMPS package. It
uses React, React Three Fiber, Vite, lil-gui, and the local monorepo packages
for `@rzmps/rzmps` and the optional physics integrations.

## Table of Contents

- [What It Shows](#what-it-shows)
- [Demo UI](#demo-ui)
- [Editor Structure](#editor-structure)
- [Preset and Scene Settings](#preset-and-scene-settings)
- [Local Development](#local-development)
- [Building](#building)
- [Monorepo Package Notes](#monorepo-package-notes)
- [Project Structure](#project-structure)
- [Adding Presets](#adding-presets)
- [License](#license)

## What It Shows

The demo includes particle presets for common renderer and module combinations:

- Fire
- Fireball
- Smoke
- Additive Smoke
- Snow
- Suzanne
- Spheres
- Cube Instances
- Suzanne Instances
- Particle Trail
- Ribbon Trail
- Collision
- Bubbles with positional audio
- Fireworks with subsystems
- Cubes and Spheres with tags

It also includes scene presets for testing environment behavior:

- Checkerboard
- HDRI lighting
- Color lights
- Built-in Three.js collision
- Ammo collision
- Rapier collision
- Jolt collision
- Wind force field
- Repulsor / attractor force fields
- Vortex force field
- World simulation space
- Light probe room based on the Three.js light probe example

## Demo UI

The landing sidebar introduces RZMPS, displays the library version, and links to
getting started, guides, API documentation, GitHub, npm, and contributors. Visitors
can share projects through the GitHub project submission form. The contributor avatars are
curated in `src/components/LandingLayout.jsx` and link to GitHub profiles.

Use the sidebar toggle to give the demo the full window, or press Escape to close
the sidebar. The sidebar starts open on each page load and overlays the full-size
canvas, so opening or closing it keeps the scene centered. The sidebar slides in
and out with the FPS and particle monitors following its edge; reduced motion
preferences disable the animation. Its Roboto Mono fonts are served locally, and
its colors follow the system light or dark theme.

The right-side editor is powered by `lil-gui`.

Use it to:

- switch particle presets
- switch scene presets
- start, pause, resume, stop, and clear the active particle system
- edit system gravity and simulation space
- tune emitter values, bursts, tags, and emission shapes
- edit subsystem trigger and inheritance options
- add and edit built-in modules
- add and edit built-in renderers
- toggle generated code output with `Show code`
- open the selected particle and scene preset source files on GitHub

The generated code panel is intended as a quick way to inspect how the current
particle system is configured.

## Editor Structure

`src/gui/ParticleSystemGUI.js` is the public GUI entry point. Focused editor
helpers live in `src/gui/particle-system-gui/`.

The editor explicitly controls initial folder state instead of relying on
`lil-gui` defaults.

Open by default:

- System
- Each emitter
- Each module
- Each renderer
- Emitter Initial Values
- LightRenderer Point Light settings

Closed by default:

- Preset Settings
- Scene Settings
- Update / Count LOD
- Emission Shape
- Bursts and individual bursts
- Vector2 / Vector3 editors
- Generic nested object / array / set editors
- Sprite Material Options
- Mesh / Trail Material
- Audio Clips

## Preset and Scene Settings

The Demo folder shows collapsed Preset Settings directly above Scene Settings when the selected preset
provides controls. Any preset can expose a plain mutable object through `system.userData.controls`:

```js
const controls = { enabled: true, strength: 1 };
system.userData.controls = controls;
```

For custom labels, ranges or folders, assign a callback instead, using the same format as scene `gui` hooks:

```js
system.userData.controls = (folder, scene, renderer) => {
  folder.add(controls, 'enabled');
  folder.add(controls, 'strength', 0, 4, 0.1).name('Strength');
};
```

Preset factories may also expose `factory.gui`; controls on the returned system take precedence.
Callbacks capture the preset's own state, while `scene` and `renderer` provide the current demo context.
Changing presets rebuilds these settings without changing the selected scene.

### Scene Settings

Scene builders are backward compatible and may simply return a cleanup function:

```js
export function buildScene(scene, renderer) {
  // setup...

  return () => {
    // cleanup...
  };
}
```

Scene builders can expose GUI controls by returning a lifecycle object with a
`gui` hook. This is preferred when controls need access to objects created while
building the scene:

```js
export function buildScene(scene, renderer) {
  const light = new THREE.DirectionalLight(0xffffff, 2);
  scene.add(light);

  return {
    cleanup() {
      scene.remove(light);
    },
    gui(folder) {
      folder.add(light, 'intensity', 0, 10).name('Light Intensity');
    },
  };
}
```

The optional `update(deltaTime)` lifecycle member works alongside `cleanup` and
`gui`. A scene builder can also expose static controls with
`buildScene.gui = (folder, scene, renderer) => { ... }`; lifecycle `gui` takes
precedence when both are present. For simple mutable state, `gui` may be an
object and the generic value editor will expose its fields.

## Local Development

From the repo root:

```bash
npm install
```

Build the local RZMPS packages before running the demo if you want to test
unpublished workspace changes:

```bash
npm run build --workspace packages/rzmps
npm run build --workspace @rzmps/rapier
npm run build --workspace @rzmps/jolt
npm run build --workspace @rzmps/ammo
```

Start the demo:

```bash
npm start --workspace apps/demo
```

Vite prints the local URL, usually:

```txt
http://localhost:3000
```

## Building

Build the demo from the repo root:

```bash
npm run build --workspace apps/demo
```

The static output is written to:

```txt
apps/demo/dist
```

The demo build script currently uses:

```bash
vite build
```

The Vite config aliases `@rzmps/rzmps` to the sibling package build output so
the demo can pick up local library rebuilds during development.

## Monorepo Package Notes

The demo imports `@rzmps/rzmps`, `@rzmps/rapier`, `@rzmps/jolt`, and
`@rzmps/ammo` as npm packages. Local development from the repo root uses npm
workspaces, so those packages resolve to sibling package folders. Build from the
repository root with `npm run scripts build:site` to bundle the workspace packages and documentation.

The publishable packages each have a `prepack` script, so `npm pack` and
`npm publish` build their `build/**/*` output automatically. The demo itself is
not published to npm.

## Project Structure

```txt
apps/demo
├── public
├── src
│   ├── assets
│   ├── components
│   ├── gui
│   ├── pages
│   └── presets
│       ├── particles
│       └── scenes
└── package.json
```

Useful places to start:

- `src/components/ParticleSystemDisplay.jsx`: loads the active particle preset
  and updates the particle system each frame.
- `src/gui/ParticleSystemGUI.js`: editor controls, preset switching, and code
  serialization.
- `../../examples`: canonical particle system examples.
- `../../examples/scenes`: scene setup examples, including physics backends.

## Adding Presets

Add a particle factory in the `examples/presets/` directory with exported metadata and
documentation source regions. Run `npm run generate --workspace @rzmps/docs` from the repository root
to discover it and create its Markdown guide. Complete the configuration explanations
and run `npm run scripts check:docs`. The registry discovers preset files automatically.
Attach author metadata with `myPreset.metadata = { id: 'myPreset', title: 'My Preset', author: 'github-user', description: '...', tags: ['example'] }`.

Add a scene preset by creating a loader in `../../examples/scenes`, then
attaching its id, title and author in `factory.metadata`; the index discovers it automatically.

Scene loaders can return a cleanup function:

```js
export default function myScene(scene) {
  // Add lights, meshes, physics worlds, helpers, etc.

  return () => {
    // Remove scene objects and dispose resources.
  };
}

myScene.metadata = { id: 'myScene', title: 'My Scene', author: 'github-user' };
```

## License

MIT

## Shared examples and visual validation

Particle factories live in the `examples/presets/` directory. The demo consumes its automatically discovered
registry directly as `examples/index.js`, preserving GUI metadata and code generation.
Scene presets live in `examples/scenes` and are imported as `examples/scenes/index.js`.
Assets live in `examples/assets/`, alongside shared helpers in `examples/utils/`.

See [contributing](../../apps/docs/README.md#writing-example-guides) for adding metadata and source regions,
authoring explanations, and generating documentation. From the repository root, build packages
then run `npm run preview -- --example fire --backend webgl` (or `webgpu`). Preview output
contains canvas PNGs, a contact sheet, and diagnostic metadata. `--scene` selects a demo scene.


## Previewing with documentation

Run `npm run scripts build:site` from the repository root to produce one `dist` containing
the demo at `/` and VitePress at `/docs/`. `npm run scripts serve:site` serves both on port
3000 and accepts `/docs` and `/docs/`.
