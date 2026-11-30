---
title: "Volumetric Fire"
example: volumetricFire
---

[View live example](https://rzmps.rzmay.com/example/volumetricFire)

# Volumetric Fire <ExampleAttribution />

<ExampleTags />

We want a compact, flickering flame with distinct orange tongues, a pale hot core, and a little gray
smoke above it. Nearby objects should receive warm light, while rising heat distorts the background.
Those cues have separate jobs: particles supply gas, the solver moves it, the volume renderer gives it
its appearance, and a small secondary sprite system supplies shimmer.

<ExamplePreview />

## Particle System Configuration

### Keep supplying heat without drawing individual flame particles

The ten-second looping system continuously supplies short-lived gas contributors. They are not visible
sprites: the persistent gas field joins their contributions into one flame and keeps flowing after
individual contributors die. This preset requires an initialized native WebGPU renderer.

The root owns its heat-distortion subsystem. Attach and update the root once per frame; updating the
subsystem separately would advance its clock twice. All configuration is kept in this preset so its
flame and shimmer can be followed without importing another example's setup.

<ExampleCode region="system" />

## Emitters

### Seed flickering tongues instead of a solid column

A small sphere releases fifty contributors per second. Their 1.2-second lifetime gives each one time
to move, while upward velocity 2.4 and radial speed one establish a rising, spreading source. Scale
0.25 controls their initial splat support. Shrinking and fading them later softens deposition before
death. These particles seed the flame; their lifetime does not determine the lifetime of existing gas.

<ExampleCode region="emitters" />

## Modules

### Let flame cool into smoke while preserving rolling motion

`GasSimulation` supplies buoyancy, pressure projection and transport. Buoyancy eight makes hot gas rise;
temperature dissipation four cools it faster than density dissipation 0.2 removes it. The remaining gas
can therefore become smoke. Vorticity confinement preserves rolling motion, whereas turbulence noise
adds motion. Very small scalar diffusion avoids rounding every flame tongue into a soft cloud.

Source strength 0.016 describes injected mass per particle per second before mass/alpha weighting;
diffusion is in world units²/second. These are physical-source controls, independent of render opacity.
Temperature-dependent dissipation multiplies the base rate, so the [1.2, 1.5] multiplier gives rates
0.24–0.3 across the configured temperature range.

The 3+3 subdivisions with both quality limits set to eight retain a 0.125-unit cell width. The physical
domain can grow independently, up to the sixteen-unit bounds cap. Automatic padding follows gas support
as well as its sources; shrinking remains enabled. These settings keep the authored flame detail from
changing simply because its domain changes size.

<ExampleCode region="modules:1" />

### Break up hot silhouettes without eroding their dense cores

A render-only `GasModule` sharpens sparse hot tongues while reducing contrast in dense hot cores.
It changes mask appearance, not stored density. Ordinary source-particle modules supply gentle upward
motion, noise, shrinking support and an alpha fade; collision kills contributors at surfaces while the
gas solver collects scene geometry for field collisions.

The alpha `Curve` holds one through normalized age 0.65, then eases to zero at death. Curve instances
are callable, so they can be supplied directly as dynamic values. Simple linear scale and temperature
rules remain short callbacks. These callbacks use normalized particle age, not wall-clock seconds.

<ExampleCode region="modules:2" />

## Renderers

### Distinguish luminous flame from externally lit smoke

The temperature color curve holds gray at low heat, passes through orange at 0.35, and reaches a pale
core at one. Its keys are `THREE.Color`s in linear color space. `.cast(...)` turns interpolated RGB
components back into a Three.js color, rather than accidentally treating those components as sRGB.

Temperature-driven density masking makes hot flame more distinct while keeping smoke softer. Local
velocity stretches detail mainly in cooler gas; low hot-region stretch preserves rapid flame flicker.
These controls change visualization without altering simulated density or transport.

Emissive modifiers make hot, dense gas approach self-lit color while cool smoke receives scene lighting.
Emissive does not cast light. Two warm `LightRenderer` lights illuminate nearby surfaces; eaz's quadratic
fade reduces their brightness as source particles age, and particle alpha dims them further.

Two samples per voxel and a 256-step limit control ray integration. Increase `samplesPerVoxel` for finer
visual sampling, and `steps` if a long ray exhausts its budget; neither changes gas resolution or density.
`lightingGridOptions` enables managed incoming scene/environment lighting for the volume.

<ExampleCode region="renderers" />

## Add the final heat shimmer

Flame should also distort what lies behind it. A transmitting sprite subsystem uses a normal-map
texture, grows while fading, and slowly rotates so it does not look like a fixed lens. Its alpha curve
fades in over the first fifth of life, holds through 0.8, then fades out. Default curve easing smooths
both transitions; the scale envelope uses `Easing.cubic.in` explicitly.

The volume renders before these transmitting sprites so they can distort the visible flame and
background. Explicit inheritance settings keep shimmer size and lifetime independent of tiny gas
contributors. The root disposes the owned distortion texture when destroyed.

<ExampleCode region="subsystems" />

To adapt the effect, change source shape and motion for the flame silhouette, cooling for the
flame-to-smoke transition, then temperature color and masking for its appearance. See
[dynamic values](../guides/dynamic-values.md) and [volume sampling](../guides/gpu-processing.md#volume-sampling).
