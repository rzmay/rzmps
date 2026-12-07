---
title: "Heat Laser"
example: heatLaser
---

[View live example](https://rzmps.rzmay.com/example/heatLaser)

# Heat Laser <ExampleAttribution />

<ExampleTags />

Build a jagged, white-hot beam that appears to burn its way across a surface. Wherever it touches,
sparks and fragments jump away, a glowing mark cools into a dark scorch, and fire gives way to smoke.
The marks keep smoking after the beam moves on; holding the beam still keeps the current spot hot.

<ExamplePreview />

## Decide what the viewer should see

This preset combines several effects because each communicates something different:

| Visual intention | Choice in this preset |
| --- | --- |
| A continuous beam of concentrated energy | Fast particles joined by pale ribbon trails and a wider orange halo |
| An unstable, jagged silhouette | Three strands with independent animated position noise |
| A clear point of contact | Particle collisions shared by the beam, marks and impact subsystems |
| Lasting surface damage | Dark, translucent scorch decals |
| Heat concentrated along the cut | Separate glowing burn decals that overlap along the sweep |
| Material being struck and chipped away | Short spark trails and surface-colored fragment meshes |
| Burns that stay active after contact | Registered decal sources emitting into one shared gas simulation |
| A hot hit point that becomes cooling smoke | Source-age cooling, reheat bursts and temperature-driven volume shading |
| Light falling onto nearby objects | Two warm particle lights, separate from emissive shading |

These are art and interaction choices for this example, not requirements imposed by RZMPS. You can
build the beam first and add the other layers as your effect needs them. The snippets below come from
one self-contained preset, with shared controls, assets and sweep state initialized at the top.

## 1. Make the beam read as continuous energy

Start with two `TrailRenderer`s. The narrow pale core provides the white-hot center, while the broader,
soft orange halo gives it a glow. Additive blending makes their overlapping light accumulate. Keeping
trail width independent of particle scale lets the beam have a visible width while its collision
particles remain small.

Both renderers follow the same particles, so their silhouettes stay together. The halo uses
`Textures.Simple` through the trail's `texture` option; a supplied Three.js material can also use `map`.
To keep the beam bright along its body, `textureStretch` holds the radial texture's center slice over
the middle and puts its fade into 0.4-unit end caps. The commented easing alternative lets you try a
softer transition without changing the texture or material.

<ExampleCode region="renderers:beam" />

The root system launches a dense stream of fast, short-lived particles toward the aim direction.
Joining them into ribbons hides the individual births and makes the stream look like a beam. Gravity
is disabled because this energy should travel straight. World-space simulation leaves existing beam
segments where they were emitted as the aim changes.

The root runs on the CPU so its collision events can directly drive the contact effects. The spark
subsystem also uses CPU simulation so its short contact trails can follow the beam without waiting
for GPU readback. Debris and the gas subsystem use GPU simulation.

<ExampleCode region="system" />

## 2. Make it jagged without losing the aim

A perfectly straight ribbon looks too clean for the unstable beam we want. Each of its three strands
gets a different noise offset, selected with `core.RibbonCondition(ribbon)` and its
`core.RibbonConditionGPU(ribbon)` counterpart, so the strands do not all
follow the same wiggle. Scrolling the noise keeps the beam moving even when the aim is stationary.

`TransformMode.Position` at transient priority adds visible offsets around the underlying trajectory.
That gives us a jagged outline without accumulating sideways drift into the beam's simulated motion.
The emitter samples a zero-radius shape in vertex mode so all collision rays start at the same point.
Even a tiny random emission volume would make a held beam's hit points wander and accumulate distance
for decal placement; the visible noise belongs on the rendered ribbons instead.
The ribbon conditions assume the original particle population; they are not suitable for grouped
particles or renderer children.

<ExampleCode region="modules:beamNoise" />

We also want contact to be consistent: the beam must end where the sparks, fragments and marks appear.
`Collision` kills beam particles on impact and supplies that shared contact event. The small custom
module removes old beam segments beyond a recent hit, preventing a ribbon from hanging in open space
when the aim suddenly moves onto a nearby wall. The hit expires when contact stops, so the beam can
extend into open space again.

<ExampleCode region="modules:beamCollision" />

The contact tracker only remembers where the beam recently hit so old ribbon segments can be trimmed.
Decal spacing and interpolation belong to `DecalRenderer`, independently of that beam lifetime rule.

<ExampleCode region="helpers:sweep" />

## 3. Separate surface damage from active heat

One dark decal can suggest damage, but it does not communicate an actively heated surface. We use two
layers: a rough, translucent scorch that remains visible as damage, and a glowing burn that represents
fresh heat. They have independent textures, opacity and deformation, so the damage can stay broad and
subdued while the smaller hot stroke looks brighter and more continuous. Its white-hot glow cools
toward the same orange used by the flame, then loses brightness as the burn cools.

We want a smooth damage trail even when the aim moves quickly. `rateOverDistance` distributes marks
along the traveled distance: slow motion does not pile up redundant stamps, and fast motion gets intermediate
placements so the stroke stays connected. The renderer handles that spacing for both decal layers.
When a beam particle expires without hitting anything, reset that distance history and start a new
warp stroke. Returning to a different surface location then creates a fresh mark without drawing a
line across the empty gap. Particles that collided before dying retain normal contact continuity.

Random rotation breaks up repeated texture stamps. `Warp.FromPoints` joins each burn to the last newly
placed mark, making the hot stroke feel continuous. Our textures soften and fade near their edges,
so the stretch cutoff can be lowered to connect neighboring visible cores before their full texture
footprints separate. Setting it to zero removes that cutoff entirely. Small segments grow gently
rather than forcing long marks, keeping the glowing cut connected while the surrounding damage
retains its softer shape.

Lifetime fades let both layers disappear gradually. The burn's callable `Curve` holds its opacity
until normalized age 0.6 and then eases out;
the scorch keeps its own simpler linear fade.

Appearance inheritance is disabled because the beam's tiny collision scale and pale color should not
determine the size or tint of surface damage. Only the glowing burns receive `emissionTags`; those
marks will become the ongoing fire and smoke sources. The scorch layer is purely visual.

<ExampleCode region="renderers:burn" />

### Keep a held hit hot

When contact holds at one position, the collision listener renews the first overlapping mark in
each layer. The burn restarts its cooling clock and sends its source a `reheat` event; the scorch
also restarts its fade so damage remains visible under a held beam. Distance-based placement runs
independently, keeping the stroke continuous as the aim moves over existing marks.
The beam's transient position noise affects rendering after collision, keeping a held contact steady.

The warp always connects from the last newly placed mark in that layer. Reheating an older mark only refreshes
its heat and emission; it cannot redirect the stroke. Each layer reads its last actual placement,
including intermediate marks added during a fast sweep. Receiver-local placement points keep that
connection attached to a moving object; different receivers are never joined.

`lifetimeHeat` uses cubic easing so a fresh mark loses its strongest heat quickly and spends more of
its lifetime cooling. The same value dims the molten glow. The scorch layer follows its own opacity
fade instead of disappearing as soon as the heat drops.

<ExampleCode region="events" />

## 4. Sell contact with sparks and fragments

Sparks make an otherwise smooth beam feel forceful. A collision-triggered subsystem throws out short,
bright particles with tiny trails. Their color cools toward red as they fade. A single eaz polynomial easing is constructed beside the
system and reused by its alpha callback; gravity and bounce
make them separate visibly from the beam.

Only a fraction of beam collisions trigger sparks. The beam needs a dense particle stream to draw a
continuous ribbon, but that does not mean every one of those particles needs a full impact burst.
Explicit inheritance keeps the sparks' lifetime, scale and color independent of the beam.

<ExampleCode region="emitters:sparks" />

### Keep contact trails responsive under a busy GPU

The sparks are a small, short-lived effect whose trail heads should stay aligned with the beam's
current contact point. `TrailRenderer` constructs trail geometry on the CPU. With GPU-simulated
particles it obtains those positions through asynchronous readback, which can arrive late when the
volume's simulation and rendering keep the GPU busy.

This preset therefore sets `gpuProcessing: false` on the spark subsystem. It updates the particles
and trail geometry together on CPU, avoiding that extra readback delay. This is a latency choice for
a small collision-driven effect, not a requirement of trail rendering. The particle-trail and
ribbon-trail examples use GPU simulation successfully under lighter workloads. Debris renders as
meshes and stays on GPU; the gas simulation also remains on GPU.

`gpuProcessing` normally defaults to `true`. Remove the spark override to use its supported GPU path
when that better suits the workload. Changing the spark backend does not reduce the cost of the
volume itself or guarantee a higher scene frame rate.


Fragments add a different cue: the surface appears to be losing small pieces of material. Their mesh
shapes come from the destruction asset, and `MaterialCopy` samples the contacted surface so debris
belongs visually to whatever the laser hits. A smaller collision-trigger ratio keeps this heavier cue
less frequent than sparks.

The fragments bounce, fade, and tumble with speed. Initial angular velocity is zero because we want
`RotationBySpeed` to own the tumble; an independent initial spin would continue after a fragment settles.
The collision radius is sized from the fragment geometry so the visible pieces can land near the surface.

Fragments must also start in front of the surface they came from. `impulseAffectsAlignment` turns each
collision child's local +Y toward the contact impulse, which points out of the struck surface. The emitter
samples only the upper hemisphere of a small sphere, so births and radial speeds face away from the surface.
The initial position then lifts each fragment by the largest collision radius. A collision sphere that starts
overlapping the surface it was born on could be resolved to the wrong side and fall through it.

<ExampleCode region="emitters:debris" />

## 5. Let each burn keep emitting after the beam leaves

Fire and smoke should come from the heated marks, not follow the laser origin. Each accepted burn
registers an emission source through `emissionTags: ['laser-burn']`. The gas system's continuous emitter
selects those sources with `sourceTags`, giving every live mark its own plume. Moving receivers carry
the sources with them.

A second emitter listens for `reheat` and adds a short, hotter burst. This makes holding the beam on a
single mark feel active, even though spacing prevents new marks from being added there. These bursts
share the contacted mark's source rather than introducing another kind of impact source.

The gas particles are short-lived contributors to one shared volume, not individually visible flame
sprites. The grid supplies the continuous visible plume, so these source particles can be relatively
sparse. Their scale shrinks and alpha fades to soften their contribution before they die. Source
clocks control the ongoing emission; particle lifetime controls each contributor's brief journey.

<ExampleCode region="emitters:gas" />

### Turn source cooling into cooler, thinner emissions

We want fresh burns to emit strongly, old burns to smoke gently, and expired burns to stop contributing.
The functional `GasModule` applies the source's heat to deposited density and temperature. Reheat
particles receive an extra temperature multiplier so renewed contact has a hotter center.

`initializeGPU` expresses this rule with nodes over the contributing particles. The fumes system
requires GPU simulation, so its unused CPU gas initializer uses `Module.CPU_UNSUPPORTED`. Registered
decal sources still stage particle births on the CPU, so the spread module retains its CPU birth hook
alongside the GPU hook. The beam and collision-event handlers still use CPU paths. Sparks use CPU simulation; debris uses
GPU simulation.
Cooling changes new deposition; gas already in the field continues to flow and dissipate normally.

<ExampleCode region="modules:cooling" />

Fresh heat should also spread more energetically. A particle-initialization module widens radial motion
for hot sources while retaining the upward bias. Cooler sources release a gentler plume. This is an
artistic emission rule separate from the gas solver's buoyancy.

<ExampleCode region="modules:spread" />

### Carry that emission into a rising, fading plume

The shared `GasSimulation` gives the deposited gas buoyancy, turbulence and vorticity, with a slight
leftward drift. Temperature dissipates faster than density so luminous flame can give way to smoke.
Density and transported color use matching dissipation rules so the remaining smoke keeps its intended
color as it fades.

Automatic bounds let burns at different locations contribute to the same domain. The chosen quality
setting keeps a consistent cell width as that domain grows. These solver settings describe the motion
we want; the flame's colors, glow and fine visual breakup belong to the renderer below.

<ExampleCode region="modules:solver" />

## 6. Make hot gas look like flame and cool gas look like smoke

A rising gas field alone could look like ordinary smoke. Temperature-driven color takes it from gray
through orange to a pale hot core. Temperature and density also control emissive shading: hot, dense
flame stays bright under colored scene lights, while cool smoke remains externally lit.

Animated density noise breaks up the volume into less uniform shapes. Its temperature-dependent
strength, contrast and frequency give flame and smoke different detail. Velocity stretching aligns some
of that detail with flow, while its lower hot-temperature multiplier preserves the flame's flickering look.
These are render-time choices; they do not change simulated gas density. Callable curves express the
opacity, emissive and color transitions at explicit temperature keys. Color keys are `THREE.Color`s;
`.cast(...)` restores the interpolated linear RGB components to that type before RZMPS consumes them.
The density-to-emissive ramp requests `Easing.linear` explicitly so it reaches one at density 0.125.

<ExampleCode region="renderers:gas" />

Emissive shading makes the flame itself visible, but does not illuminate nearby surfaces. Grouped warm
`LightRenderer` lights provide that cue without giving every gas contributor a real scene light.
Their brightness falls with estimated source heat and particle
age, so fresh burns illuminate the scene more than cooling smoke. Grouped lights use a representative
particle's source, making this a deliberate artistic approximation rather than a gas-cell temperature readback.

<ExampleCode region="renderers:lights" />

## 7. Add the interaction and own the result

The controller smooths pointer aim so fast movement draws a connected stroke. Its optional automatic
path pauses, sweeps, revisits an older burn and points toward the floor, showing both ongoing cooling
and reheating without user input. Pointer raycasts choose the aim target; particle collisions still
choose the actual contact.

The preferred **Wall and Sphere** scene supplies simple receivers and an optionally moving sphere.
It is useful for seeing marks and sources stay attached, but the preset can target other scenes too.
Clearing marks when the scene changes prevents old receivers from retaining this effect's sources.

<ExampleCode region="modules:aim" />

The root owns the spark, debris and gas subsystems. Attach it to the scene and update that root once;
its children share its timing. The beam and sparks use CPU simulation; debris and gas use GPU simulation
and require native WebGPU. Initialize the renderer before updating. The existing optional `prepare()` call
can allocate and compile GPU resources ahead of the first interaction.

`system.userData.heatLaser` exposes demo controls and `aimAt(point)`. Setting `controls.enabled` to
false stops the beam while existing marks keep cooling. Destroying the root releases its subsystems;
the preset also disposes the textures, materials, fragment geometry and event handlers it owns.
The same controls object is published as `system.userData.controls`, which the demo editor exposes
under System → Preset Controls. Scene controls remain in their own folder.

<ExampleCode region="lifecycle" />

To adapt the look, start with beam width and noise for its silhouette, decal overlap and lifetime for
the heated stroke, then source cooling and gas appearance for the flame-to-smoke transition. Those
choices give each layer a clear job rather than making one parameter control the whole effect.

See [decals](../guides/decals.md), [emission sources](../guides/emission-sources-events.md), and
[source-aware GPU initialization](../guides/gpu-processing.md#source-aware-gas-initialization) for the
underlying APIs.
