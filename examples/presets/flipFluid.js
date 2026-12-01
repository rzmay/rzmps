import * as THREE from 'three';
import { Curve } from 'curves';
import { Easing } from 'eaz';
import { If, uniform, vec4 } from 'three/tsl';
import {
  ColorOverLifetime,
  Collision,
  DistortionBySize,
  Emitter,
  EmissionShape,
  FLIPSimulation,
  FluidBoundsPolicy,
  ParticleSystem,
  ScaleOverLifetime,
  SpriteRenderer,
  SpriteMaterialType,
  SurfaceRenderer,
  Textures,
  SurfaceAttachment,
} from '@rzmps/rzmps';
import fluidTeapotScene from '../scenes/fluidTeapot.js';
import sprayAlpha from '../assets/images/spray_alpha.png?url';
import bubbleNormal from '../assets/images/simple_norm.png?url';

export default async function createFlipFluid() {
  // #region docs:modules:1
  // Preserve a flowing body of water while correcting compressed markers and respecting the vessel.
  const flip = new FLIPSimulation({
    // Use the same membership settings accepted by Three's collision backends.
    collisionOptions: {
      surfaceThickness: 0.02,
      // Preserve the narrow open lip after conservative occupancy reconstruction.
      bakedFieldResolution: 96,
    },
    boundsPolicy: FluidBoundsPolicy.Kill,
    automaticPadding: true,
    spatialGridOptions: {
      maxBounds: 10,
      brickSubdivisions: 3,
      cellSubdivisions: 4,
      powerOfTwoBounds: true,
      autoExpand: false,
      expansionHysteresis: 0.35,
    },
    pressureIterations: 28,
    externalForce: new THREE.Vector3(0, 0, 0),
    maxVelocity: 6,
    picRatio: 0.08,
    collisionIterations: 4,
    particleSeparation: 0.5,
    particleSpacing: 1.1,
  });
  // #endregion docs:modules:1

  // #region docs:renderers:surface
  // Reconstruct a continuous water surface instead of exposing the individual liquid markers.
  const liquidSurface = new SurfaceRenderer({
    bounds: new THREE.Box3(new THREE.Vector3(-8, -8, -8), new THREE.Vector3(8, 8, 8)),
    voxelSize: 0.0625,
    spatialGridOptions: { brickSubdivisions: 3, cellSubdivisions: 3 },
    fieldSmoothingIterations: 1,
    fieldSmoothing: 0.2,
    fieldClosing: 0.1,
    anisotropy: 0.35,
    anisotropyMaxStretch: 1.5,
    smoothingIterations: 1,
    smoothingStrength: 1,
    material: new SurfaceRenderer.LiquidMaterial({
      color: 'white',
      // Keep this preset's appearance independent of the material's general-purpose defaults.
      flow: {
        gradient: ['#a8daed', '#f5fbff'],
        roughness: [0.025, 0.7],
        normalStrength: [0.045, 0.22],
        noiseFrequency: [3, 6],
        distortion: [0, 0.65],
        advection: [0.6, 0.6],
        velocityRange: [0.2, 3],
        deformationRange: [0.5, 6],
        vorticityRange: [4, 20],
      },
      transmission: 0.9,
      thickness: 0.3,
      ior: 1.333,
      attenuationColor: new THREE.Color('#b7e4ee'),
      attenuationDistance: 3,
    }),
  });

  // #endregion docs:renderers:surface

  // #region docs:system:1
  // #region docs:emitters:1
  const systemEmitters = [
    new Emitter({
      source: EmissionShape.Sphere(0.18, 12, 8),
      rate: 450,
      radialSpeed: 0.04,
      initialValues: {
        lifetime: 30,
        mass: 1,
        speed: 1,
        scale: new THREE.Vector3(0.085, 0.085, 0.085),
        color: new THREE.Color('#7cc7ff'),
        alpha: 0.8,
        velocity: new THREE.Vector3(0.04, -0.3, 0.01),
      },
    }),
  ];
  // #endregion docs:emitters:1

  // #region docs:modules:2
  const systemModules = [flip];
  // #endregion docs:modules:2

  // #region docs:renderers:1
  const systemRenderers = [liquidSurface];
  // #endregion docs:renderers:1

  const system = new ParticleSystem({
    maxParticles: 32000,
    duration: 0,
    looping: true,
    gravity: new THREE.Vector3(0, -5.2, 0),
    gravityModifier: 1,
    emitters: systemEmitters,
    modules: systemModules,
    renderers: systemRenderers,
  });
  // #endregion docs:system:1

  // #region docs:spray
  // #region docs:system:2
  // A quick linear fade-in hides individual births; the lifetime tail removes spent droplets.
  const sprayFadeIn = new Curve({ 0: [0, Easing.linear], 0.15: [1, Easing.linear] });
  // #region docs:emitters:2
  const sprayEmitters = [
    new Emitter({
      source: EmissionShape.Sphere(0.015, 8, 4),
      rate: 50,
      radialSpeed: [0.1, 0.4],
      initialValues: {
        lifetime: [0.5, 1],
        scale: [0.15, 0.75],
        color: new THREE.Color('white'),
        alpha: [0.08, 0.15],
        rotation: [new THREE.Vector3(), new THREE.Vector3(0, 0, Math.PI * 2)],
        angularVelocity: [new THREE.Vector3(0, 0, -0.5), new THREE.Vector3(0, 0, 0.5)],
      },
    }),
  ];
  // #endregion docs:emitters:2

  // #region docs:modules:3
  const sprayModules = [
    new ScaleOverLifetime({ scale: time => 1 - 0.7 * time }),
    new ColorOverLifetime({ alpha: time => sprayFadeIn(time) * (1 - time) }),
    // The soft sprite is larger than the droplet's collision footprint.
    new Collision({ lifetimeLoss: 1, radiusScale: 0.1 }),
  ];
  // #endregion docs:modules:3

  // #region docs:renderers:2
  const sprayRenderers = [
    new SpriteRenderer(Textures.Default, {
      alphaMap: sprayAlpha,
      softParticleDistance: 0.2,
      materialOptions: {
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      },
    }),
  ];
  // #endregion docs:renderers:2

  const spray = new ParticleSystem({
    maxParticles: 4000,
    duration: 0,
    looping: true,
    gravity: new THREE.Vector3(0, -5.2, 0),
    gravityModifier: 1,
    emitters: sprayEmitters,
    modules: sprayModules,
    renderers: sprayRenderers,
  });
  // #endregion docs:system:2
  spray.name = 'Liquid Spray';

  // Reuse the fine liquid index instead of constructing a much coarser second neighborhood grid.
  system.addSubSystem(spray, {
    emitContinuous: true,
    ratio: 0.4,
    inheritVelocity: 1,
    inheritScale: 0,
    inheritLifetime: 0,
    inheritAlpha: 0,
    inheritColor: 0,
    shouldEmitGPU: FLIPSimulation.SprayCondition({
      minimumSpeed: 0.8,
      minimumAge: 0.05,
      maximumNeighbors: 50,
      neighborRadius: 1.5,
      spatialGridOptions: {
        ...flip.spatialGridOptions,
      },
    }),
  });

  // #endregion docs:spray

  // #region docs:foam
  // Borrow bubble shading while retaining the liquid's surface attachment and emission rules.
  const foamTransmission = new THREE.TextureLoader().load(Textures.Simple);
  const foamDistortion = new THREE.TextureLoader().load(bubbleNormal);
  const foamFadeIn = new Curve({ 0: [0, Easing.linear], 0.15: [1, Easing.linear] });
  const foam = new ParticleSystem({
    maxParticles: 6000,
    duration: 0,
    looping: true,
    gravityModifier: 0,
    emitters: [
      new Emitter({
        source: EmissionShape.Sphere(0.015, 8, 4),
        rate: 20,
        initialValues: {
          lifetime: [2.5, 5],
          scale: [0.02, 0.08],
          color: new THREE.Color('#ffffff'),
        },
      }),
    ],
    modules: [
      new SurfaceAttachment({
        surface: liquidSurface,
        samplerGPU: liquidSurface.sampleSurfaceGPU,
        offset: 0.018,
        adhesion: 90,
        tangentialDrag: 2.5,
        inheritSurfaceVelocity: 1,
        detachDistance: 0.18,
        killOnDetach: true,
      }),
      new ColorOverLifetime({ alpha: time => foamFadeIn(time) * (1 - time) }),
      new ScaleOverLifetime({ scale: t => 1 + 0.25 * t }),
      new DistortionBySize({ sizeRange: [0, 1], distortionStrength: [0, 1] }),
    ],
    renderers: [
      new SpriteRenderer(Textures.Circle, {
        material: SpriteMaterialType.Lit,
        softParticles: true,
        softParticleDistance: 0.02,
        children: {
          count: [0, 5],
          radius: 0.04,
          scale: [0.85, 0.55],
          alpha: [0.8, 0.55],
        },
        materialOptions: {
          depthWrite: false,
          blending: THREE.NormalBlending,
          roughness: 0.1,
          metalness: 0.5,
          sphericalNormals: 1,
          normalLighting: 1,
          transmissionMap: foamTransmission,
          transmission: 0.5,
          distortionMap: foamDistortion,
          distortionStrength: -0.1,
        },
      }),
    ],
  });
  foam.name = 'Liquid Foam';
  foam.addEventListener('destroyed', () => {
    foamTransmission.dispose();
    foamDistortion.dispose();
  });
  const foamCondition = FLIPSimulation.FoamCondition({
    minimumDeformity: 0.5,
    samplerGPU: liquidSurface.sampleSurfaceGPU,
    minimumNeighbors: 3,
    maximumNeighbors: 24,
    neighborRadius: 2,
  });
  // The parent simulates in local space; surface queries return world-space outward normals.
  const foamToWorld = uniform(system.matrixWorld);
  const upwardFoamCondition = (particle, dt, context) => {
    const selected = foamCondition(particle, dt, context).toVar();

    If(selected, () => {
      const position = foamToWorld.mul(vec4(particle.position, 1)).xyz;
      const surface = liquidSurface.sampleSurfaceGPU(position);
      selected.assign(surface.valid.and(surface.normal.y.greaterThanEqual(0)));
    });

    return selected;
  };
  upwardFoamCondition.spatialGridOptions = { ...flip.spatialGridOptions };
  system.addSubSystem(foam, {
    emitContinuous: true,
    ratio: 0.3,
    inheritVelocity: 1,
    inheritScale: 0,
    inheritLifetime: 0,
    inheritAlpha: 0,
    inheritColor: 0,
    shouldEmitGPU: upwardFoamCondition,
  });

  // #endregion docs:foam

  system.name = 'FLIP Fluid';
  system.position.set(0, 0, 0);

  return system;
}

/** @type {import('../types').ExampleMetadata} */
createFlipFluid.metadata = {
  author: 'rzmay',
  id: 'flipFluid',
  title: 'FLIP Fluid',
  description: 'A pouring FLIP liquid with a reconstructed water surface, spray and attached foam.',
  tags: ['fluid', 'liquid', 'flip', 'surface', 'spray', 'foam', 'webgpu'],
  category: 'effects',
  previewSettings: { backend: 'webgpu', scene: fluidTeapotScene, duration: 10, warmup: 60 },
};
