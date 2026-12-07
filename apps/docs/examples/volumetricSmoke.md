---
title: "Volumetric Smoke"
example: volumetricSmoke
---

[View live example](https://rzmps.rzmay.com/example/volumetricSmoke)

# Volumetric Smoke <ExampleAttribution />

<ExampleTags />

We want a continuous, rolling smoke cloud rather than separate puffs or a narrow chimney column.
It should rise, broaden gently, and fade before it envelops the scene. A uniform warm-gray tint with
only a mild reddish cast keeps the result readable as smoke rather than flame.

<ExamplePreview />

## Particle System Configuration

### Separate the short-lived sources from the lasting cloud

The looping system continuously emits contributors into a native WebGPU gas simulation. Gravity is
disabled for those particles so deposition does not sink toward the floor. Contributors disappear
quickly, but gas already deposited in the Eulerian field keeps moving and dissipating independently.

Attach the returned system to your scene and update it after initializing the renderer. The source,
solver and volume renderer are configured together in this self-contained factory; there is no
separate smoke sprite layer to synchronize.

<ExampleCode region="system" />

## Emitters

### Start with a broad, continuous source

One hundred particles per second leave a 0.45-unit sphere. Radial speed 0.5 gently broadens the cloud while
upward velocity 1.6 starts its ascent. Short 0.7-second lifetimes and shrinking splat support keep
contributors local instead of letting them seed distant gas. There is no burst gate: continuity comes
from ongoing emission and the field retaining previous contributions.

White particles deliberately carry no tint. The renderer supplies one warm-gray color for the whole
cloud, which makes it easier to adjust its appearance without changing deposition.

<ExampleCode region="emitters" />

## Modules

### Encourage rising, rolling smoke rather than an expanding ground cloud

Buoyancy two lifts warm gas, temperature dissipation 1.2 cools it, and density dissipation 0.75 removes
it over time. Velocity dissipation damps motion independently. Scalar diffusion spreads concentration;
turbulence noise introduces motion, while vorticity confinement preserves curls already present.
These have different purposes: changing noise masking later will not make the simulated gas roll.

Source strength 0.5 sets deposited mass per particle per second before mass/alpha weighting. Diffusivity
0.005 uses world units²/second, so changing grid quality does not intentionally change those physical
rates. `Curve.decreaseFloat(Easing.linear)` cools each contributor from full temperature to zero across
its normalized lifetime; the explicit linear easing avoids the curve package's default eased ramp.

The particles also receive mild upward force and noise. Their scale decreases linearly, and an alpha
curve holds full contribution through age 0.65 before easing to zero. A two-value `DynamicValue` range
would randomize instead of describing this timed fade. Collision kills contributors at surfaces; the
gas simulation separately collects geometry so already-deposited gas respects obstacles.

The 4+3 subdivisions demonstrate automatic quality from 0.0625 to 0.125-unit cells, using reference sides
8 through 16. `maxVolumeQuality: 16` prevents coarsening beyond 0.125, including when the physical domain
keeps growing. Automatic padding follows actual gas support, and delayed shrinking avoids repeated
domain changes. Render sampling remains a separate choice.

<ExampleCode region="modules" />

## Renderers

### Keep one smoke color while adding finer wisps

The renderer multiplies transported white color by `color: '#867979'`, giving the desired slightly
reddish gray. There is no temperature color gradient: cooling should change the motion and persistence,
not turn this smoke into fire. Scene lighting can still vary its brightness and tint.
Color dissipation returns transported color toward neutral white, revealing the renderer's tint rather
than darkening the cloud. White contributors therefore keep the same tint as density dissipates.

Animated density noise adds visual breakup without changing stored density. Stretching its coordinates
along local flow makes detail align with the plume, tapering to an unstretched mask at rest. This is a
render-only detail control, separate from turbulence in the simulation.

Four samples per voxel and a 256-step limit resolve the masked edges. `samplesPerVoxel` is the intended
visual-quality control at coarse simulation qualities: increasing it reduces sampling distance without
changing opacity or simulation resolution. Increase `steps` too if long rays exhaust the sample budget.
No appearance compensation is applied automatically when quality changes.

`lightingGridOptions` enables incoming scene and environment lighting. The renderer manages that grid
and refreshes it when lights move or the environment changes, including while simulation is paused.

<ExampleCode region="renderers" />

To adapt this cloud, change source spread and buoyancy first, then density dissipation for persistence.
Use opacity and density noise for appearance rather than trying to reproduce simulation motion through
masking alone. See [dynamic values](../guides/dynamic-values.md) and
[volume sampling](../guides/gpu-processing.md#volume-sampling).
