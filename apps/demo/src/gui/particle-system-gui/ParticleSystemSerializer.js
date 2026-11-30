import { serializeCurve } from '../serializeCurve';
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import {
  AudioRenderer,
  Renderer,
  GasSimulation,
  GasModule,
  FLIPSimulation,
  VolumeRenderer,
  SurfaceRenderer,
  SurfaceAttachment,
  DecalRenderer,
  SurfaceLossPolicy,
  Boids,
  Collision,
  EmissionSource,
  EndBehavior,
  SimulationSpace,
  SourceLossBehavior,
  LightRenderer,
  MeshRenderer,
  Module,
  ParticleForceField,
  NoiseModule,
  TransformByNoise,
  SpriteRenderer,
  Textures,
  TrailRenderer,
} from '@rzmps/rzmps';
import { AUDIO_BUFFER_SOURCE_KEY, RAW_CODE } from './constants';

export class ParticleSystemSerializer {
  constructor(host) {
    this.host = host;
  }

  get system() {
    return this.host.system;
  }

  serializeParticleSystem() {
    const imports = new Set([
      'EndBehavior',
      'SimulationSpace',
      'SourceLossBehavior',
      'ParticleSystem',
      'Emitter',
      'EmissionShape',
      'EmissionSource',
    ]);
    this.collectImports(this.system, imports);
    this.usesEasing = false;
    this.tslImports = new Set();
    this.usesCurves = false;

    // Keep shared sampling owners as references, never serialize their live storage graphs.
    this.surfaceReferences = new Map();
    const surfaces = [];
    const collectSurfaces = system => {
      for (const module of system.modules) {
        if (!(module instanceof SurfaceAttachment) || !(module.surface instanceof SurfaceRenderer)
          || this.surfaceReferences.has(module.surface)) continue;
        const name = `liquidSurface${surfaces.length + 1}`;
        this.surfaceReferences.set(module.surface, name);
        surfaces.push(module.surface);
        imports.add('SurfaceRenderer');
      }
      system.subSystems?.forEach((_options, child) => collectSurfaces(child));
    };
    collectSurfaces(this.system);
    const surfaceLines = surfaces.map(surface =>
      `const ${this.surfaceReferences.get(surface)} = ${this.serializeRenderer(surface, false)};`);
    const counter = { value: 0 };
    const rootName = 'particleSystem';
    const systemLines = this.serializeParticleSystemTree(this.system, rootName, counter);

    const lines = [
      "import * as THREE from 'three';",
      `import { ${Array.from(imports).sort().join(', ')} } from '@rzmps/rzmps';`,
    ];

    if (this.tslImports.size) lines.push(`import { ${[...this.tslImports].sort().join(', ')} } from 'three/tsl';`);

    if (this.usesCurves) lines.push("import { Curve } from 'curves';");
    if (this.usesEasing) {
      lines.push("import { Easing } from 'eaz';");
    }

    lines.push(...surfaceLines, ...systemLines, '', `export default ${rootName};`, '');
    this.usesEasing = false;
    this.usesCurves = false;
    return lines.join('\n');
  }

  collectImports(system, imports) {
    system.modules.forEach(module => imports.add(module.constructor.name));
    system.renderers.forEach(renderer => {
      imports.add(renderer.constructor.name);
      if (renderer instanceof DecalRenderer) imports.add('SurfaceLossPolicy');
      if (this.rendererUsesBuiltInTexture(renderer)) {
        imports.add('Textures');
      }
    });
    system.subSystems?.forEach((_options, subSystem) => this.collectImports(subSystem, imports));
  }

  serializeParticleSystemTree(system, variableName, counter) {
    const lines = this.serializeParticleSystemDeclaration(system, variableName);

    system.subSystems?.forEach((options, subSystem) => {
      counter.value += 1;
      const subName = `${variableName}SubSystem${counter.value}`;
      lines.push('');
      lines.push(...this.serializeParticleSystemTree(subSystem, subName, counter));
      lines.push(`${variableName}.addSubSystem(${subName}, ${this.serializeSubSystemOptions(options)});`);
    });

    return lines;
  }

  serializeParticleSystemDeclaration(system, variableName) {
    const emitters = system.emitters.map(emitter => this.serializeEmitter(emitter)).join(',\n');
    const modules = system.modules.map(module => this.serializeModule(module)).join(',\n');
    const renderers = system.renderers.map(renderer => this.serializeRenderer(renderer)).join(',\n');
    const lines = [
      `const ${variableName} = new ParticleSystem({`,
      `  gravity: ${this.serializeValue(system.gravity)},`,
      `  gravityModifier: ${this.serializeValue(system.gravityModifier)},`,
      `  inheritVelocity: ${this.serializeValue(system.inheritVelocity)},`,
      `  simulationSpace: ${this.serializeEnum('SimulationSpace', SimulationSpace, system.simulationSpace, 'Local')},`,
      `  sourceLossBehavior: ${this.serializeEnum(
        'SourceLossBehavior',
        SourceLossBehavior,
        system.sourceLossBehavior,
        'Detach',
      )},`,
      `  simulationSpaceTransform: ${this.serializeValue(
        system.simulationSpaceTransform instanceof THREE.Object3D
          ? system.simulationSpaceTransform.matrixWorld
          : system.simulationSpaceTransform,
      )},`,
      `  useSpatialEffects: ${this.serializeValue(system.useSpatialEffects)},`,
      `  spatialEffectBoundsFiltering: ${this.serializeValue(system.spatialEffectBoundsFiltering)},`,
      `  simulationSpeed: ${this.serializeValue(system.simulationSpeed)},`,
      `  substep: ${this.serializeValue(system.substep)},`,
      `  substepDeltaTime: ${this.serializeValue(system.substepDeltaTime)},`,
      `  maxCatchup: ${this.serializeValue(system.maxCatchup)},`,
      `  gpuProcessing: ${this.serializeValue(system.gpuProcessing)},`,
      `  gpuDebug: ${this.serializeValue(system.gpuDebug)},`,
      `  gpuDebugInterval: ${this.serializeValue(system.gpuDebugInterval)},`,
      `  duration: ${this.serializeValue(system.duration)},`,
      `  prewarm: ${this.serializeValue(system.prewarm)},`,
      `  prewarmFPS: ${this.serializeValue(system.prewarmFPS)},`,
      `  looping: ${this.serializeValue(system.looping)},`,
      `  endBehavior: ${this.serializeEndBehavior(system.endBehavior)},`,
      `  maxParticles: ${this.serializeValue(system.maxParticles)},`,
      `  initialCapacity: ${this.serializeValue(system.initialCapacity)},`,
      `  capacityGrowthThreshold: ${this.serializeValue(system.capacityGrowthThreshold)},`,
      `  maxCullingMode: ${this.serializeValue(system.maxCullingMode)},`,
      `  simulationDistance: ${this.serializeValue(system.simulationDistance)},`,
      `  lod: ${this.serializeValue(system.lod)},`,
      `  useLiveCubemap: ${this.serializeValue(system.useLiveCubemap)},`,
      `  cubemapSettings: ${this.serializeValue({ fps: system.liveCubemap.fps,
        resolutionScale: system.liveCubemap.resolutionScale, intensity: system.liveCubemap.intensity })},`,
      '  emitters: [',
      this.indent(emitters, 4),
      '  ],',
      '  modules: [',
      this.indent(modules, 4),
      '  ],',
      '  renderers: [',
      this.indent(renderers, 4),
      '  ],',
      '});',
    ];

    if (system.name) lines.push(`${variableName}.name = ${JSON.stringify(system.name)};`);
    if (!system.position.equals(new THREE.Vector3())) {
      lines.push(`${variableName}.position.set(${system.position.x}, ${system.position.y}, ${system.position.z});`);
    }

    return lines;
  }

  serializeEnum(name, choices, value, fallback) {
    const key = Object.keys(choices).find(key => choices[key] === value) ?? fallback;
    return `${name}.${key}`;
  }

  serializeEndBehavior(value) {
    return this.serializeEnum('EndBehavior', EndBehavior, value, 'None');
  }

  serializeSubSystemOptions(options) {
    return this.serializeValue({
      eventScope: options.eventScope,
      shouldEmit: options.shouldEmit,
      shouldEmitGPU: options.shouldEmitGPU,
      ratio: options.ratio,
      emitContinuous: options.emitContinuous,
      emitOnCollision: options.emitOnCollision,
      emitOnSpawn: options.emitOnSpawn,
      emitOnDeath: options.emitOnDeath,
      inheritScale: options.inheritScale,
      inheritLifetime: options.inheritLifetime,
      inheritColor: options.inheritColor,
      inheritAlpha: options.inheritAlpha,
      inheritMass: options.inheritMass,
      inheritVelocity: options.inheritVelocity,
      impulseAffectsCount: options.impulseAffectsCount,
      impulseAffectsScale: options.impulseAffectsScale,
      impulseAffectsSpeed: options.impulseAffectsSpeed,
      impulseAffectsLifetime: options.impulseAffectsLifetime,
      impulseAffectsMass: options.impulseAffectsMass,
      impulseAffectsAlignment: options.impulseAffectsAlignment,
      impulseThreshold: options.impulseThreshold,
    });
  }

  serializeEmitter(emitter) {
    const initialValues = this.serializeValue(emitter.initialValues);
    const bursts = this.serializeValue(emitter.bursts.map(({ time, count }) => ({ time, count })));
    const lodOptions = this.serializeLODOptions(emitter, true);
    return [
      'new Emitter({',
      `  source: ${this.serializeEmissionShape(emitter.source)},`,
      `  rate: ${this.serializeValue(emitter.rate)},`,
      `  rateOverDistance: ${this.serializeValue(emitter.rateOverDistance)},`,
      `  radialSpeed: ${this.serializeValue(emitter.radialSpeed)},`,
      `  alignment: ${this.serializeValue(emitter.alignment)},`,
      ...lodOptions,
      `  tags: ${this.serializeValue(emitter.tags)},`,
      `  tagSelection: ${this.serializeValue(emitter.tagSelection)},`,
      `  bursts: ${bursts},`,
      `  initialValues: ${initialValues},`,
      '})',
    ].join('\n');
  }

  serializeEmissionShape(shape) {
    const geometry = shape.geometry;
    const params = geometry.parameters ?? {};
    const volumeSamples = shape.volumeSamples === 'auto' ? "'auto'" : shape.volumeSamples;
    let expression;
    if (geometry.type.includes('Box')) {
      expression = `EmissionShape.Box(${params.width ?? 1}, ${params.height ?? 1}, ${params.depth ?? 1})`;
    } else if (geometry.type.includes('Cone')) {
      expression = `EmissionShape.Cone(${params.radius ?? 1}, ${params.height ?? 1}, ${params.radialSegments ?? 16})`;
    } else if (geometry.type.includes('Torus')) {
      expression =
        'EmissionShape.Torus(' +
        `${params.radius ?? 1}` +
        ', ' +
        `${params.tube ?? 0.4}` +
        ', ' +
        `${params.radialSegments ?? 16}` +
        ', ' +
        `${params.tubularSegments ?? 32}` +
        ', ' +
        `${params.arc ?? Math.PI * 2}` +
        ')';
    } else if (geometry.type.includes('Sphere')) {
      expression =
        'EmissionShape.Sphere(' +
        `${params.radius ?? 1}` +
        ', ' +
        `${params.widthSegments ?? params.radialSegments ?? 16}` +
        ', ' +
        `${params.heightSegments ?? 8}` +
        ')';
    } else {
      return (
        'new EmissionShape({ geometry: new THREE.BufferGeometry() /* replace with ' +
        `${geometry.type}` +
        ' */, source: EmissionSource.' +
        `${this.emissionSourceName(shape.source)}` +
        ', volumeSamples: ' +
        `${volumeSamples}` +
        ' })'
      );
    }
    const overrides = [];
    if (shape.source !== EmissionSource.Volume)
      overrides.push(`source: EmissionSource.${this.emissionSourceName(shape.source)}`);
    if (shape.volumeSamples !== 'auto') overrides.push(`volumeSamples: ${volumeSamples}`);
    return overrides.length > 0 ? `Object.assign(${expression}, { ${overrides.join(', ')} })` : expression;
  }

  serializeModule(module) {
    if (module instanceof SurfaceAttachment) {
      const liquid = module.surface instanceof SurfaceRenderer;
      const reference = this.surfaceReferences?.get(module.surface);
      const surface = liquid ? this.rawCode(reference ?? 'surface') : module.surface instanceof THREE.Mesh
        ? this.rawCode(this.serializeMesh(module.surface)) : undefined;
      const samplerGPU = liquid && module.samplerGPU === module.surface.sampleSurfaceGPU
        ? this.rawCode(`${reference ?? 'surface'}.sampleSurfaceGPU`) : module.samplerGPU;
      const code = `new SurfaceAttachment(${this.serializeValue({
        surface, sampler: module.sampler, samplerGPU,
        offset: module.offset, adhesion: module.adhesion, tangentialDrag: module.tangentialDrag,
        inheritSurfaceVelocity: module.inheritSurfaceVelocity, detachDistance: module.detachDistance,
        killOnDetach: module.killOnDetach, priority: module.priority,
        ...this.getLODOptions(module), tags: module.tags,
      })})`;
      return liquid && !reference
        ? `(() => { const surface = ${this.serializeRenderer(module.surface)}; return ${code}; })()` : code;
    }
    if (module instanceof GasModule) {
      return `new GasModule(${this.serializeValue({
        ...module.options, priority: module.priority, tags: module.tags, enabled: module.enabled,
      })})`;
    }
    if (module instanceof GasSimulation) {
      return `new GasSimulation(${this.serializeValue({
        temperatureRange: module.temperatureRange,
        // Preserve the narrower opt-in independently of support implied by broad discovery.
        supportForceFields: module.requireSpatialEffects?.includes(ParticleForceField) ?? false,
        supportSpatialEffects: module.supportSpatialEffects,
        densityRange: module.densityRange,
        ...Object.fromEntries(['turbulenceNoiseStrength', 'vorticityStrength', 'densityDissipation',
          'temperatureDissipation', 'velocityDissipation', 'colorDissipation', 'turbulenceNoiseFrequency']
          .flatMap(name => ['Temperature', 'Density'].map(state => {
            const key = `${name}By${state}`;
            return [key, module[key]];
          }))),
        collisionOptions: module.collisionOptions,
        maxActiveBricks: module.maxActiveBricks,
        advectionMethod: module.advectionMethod,
        boundsPolicy: module.boundsPolicy,
        bounds: module.autoBounds ? undefined : module.bounds,
        automaticPadding: module.automaticPadding,
        showGridHelper: module.showGridHelper,
        spatialGridOptions: module.spatialGridOptions,
        ...this.getFluidPressureOptions(module),
        externalForce: module.externalForce,
        maxVelocity: module.maxVelocity,
        colorDissipation: module.colorDissipation,
        densityDissipation: module.densityDissipation,
        densityCutoff: module.densityCutoff,
        temperatureDissipation: module.temperatureDissipation,
        velocityDissipation: module.velocityDissipation,
        buoyancy: module.buoyancy,
        weight: module.weight,
        sourceStrength: module.sourceStrength,
        velocitySourceStrength: module.velocitySourceStrength,
        sourceTemperature: module.sourceTemperature,
        temperatureOverLifetime: module.temperatureOverLifetime,
        scalarDiffusion: module.scalarDiffusion,
        vorticityStrength: module.vorticityStrength,
        turbulenceNoiseStrength: module.turbulenceNoiseStrength,
        turbulenceNoiseFrequency: module.turbulenceNoiseFrequency,
        turbulenceNoiseSpeed: module.turbulenceNoiseSpeed,
        turbulenceNoiseOctaves: module.turbulenceNoiseOctaves,
        ...this.getLODOptions(module),
        tags: module.tags,
      })})`;
    }
    if (module instanceof FLIPSimulation) {
      return `new FLIPSimulation(${this.serializeValue({
        collisionOptions: module.collisionOptions,
        bounds: module.autoBounds ? undefined : module.bounds,
        boundsPolicy: module.boundsPolicy,
        automaticPadding: module.automaticPadding,
        showGridHelper: module.showGridHelper,
        spatialGridOptions: module.spatialGridOptions,
        ...this.getFluidPressureOptions(module),
        externalForce: module.externalForce,
        maxVelocity: module.maxVelocity,
        picRatio: module.picRatio,
        advectParticles: module.advectParticlesEnabled,
        collisionIterations: module.collisionIterations,
        particleSeparation: module.particleSeparation,
        particleSpacing: module.particleSpacing,
        ...this.getLODOptions(module),
        tags: module.tags,
      })})`;
    }

    if (module instanceof Collision) {
      return `new Collision(${this.serializeValue({
        dampen: module.dampen,
        bounce: module.bounce,
        lifetimeLoss: module.lifetimeLoss,
        applyImpulses: module.applyImpulses,
        radiusScale: module.radiusScale,
        radiusOffset: module.radiusOffset,
        minKillSpeed: module.minKillSpeed,
        maxKillSpeed: module.maxKillSpeed,
        ...this.getLODOptions(module),
        tags: module.tags,
      })})`;
    }

    // Serialize derived noise behavior before the generic base class.
    if (module instanceof TransformByNoise) {
      return `new TransformByNoise(${this.serializeValue({
        ...module.options,
        transformMode: module.transformMode,
        octaves: module.octaves,
        frequency: module.frequency,
        lacunarity: module.lacunarity,
        persistence: module.persistence,
        time: module.time,
        offset: module.offset,
        ...this.getLODOptions(module),
        tags: module.tags,
      })})`;
    }

    if (module instanceof NoiseModule) {
      const runtime = module;
      return `new NoiseModule(${JSON.stringify(runtime.key)}, ${this.serializeValue({
        octaves: runtime.octaves,
        frequency: runtime.frequency,
        lacunarity: runtime.lacunarity,
        persistence: runtime.persistence,
        time: runtime.time,
        offset: runtime.offset,
        ...this.getLODOptions(runtime),
        tags: runtime.tags,
      })})`;
    }

    if (module instanceof Boids) {
      return `new Boids(${this.serializeValue({
        octreeOptions: module.octreeOptions,
        spatialGridOptions: module.spatialGridOptions,
        speed: module.speed,
        alignmentWeight: module.alignmentWeight,
        cohesionWeight: module.cohesionWeight,
        separationWeight: module.separationWeight,
        affectorWeight: module.affectorWeight,
        affectorDistance: module.affectorDistance,
        steering: module.steering,
        particleAffectors: module.particleAffectors,
        ...this.getLODOptions(module),
        tags: module.tags,
      })})`;
    }

    if (module.constructor === Module) {
      // Export constructor inputs, never the live octree/grid and their cyclic particle references.
      const options = this.serializeValue({
        priority: module.priority,
        tags: module.tags,
        events: module.events,
        eventScope: module.eventScope,
        prepare: module._prepare,
        initializeParticle:
          module.initializeParticle === Module.prototype.initializeParticle ? undefined : module.initializeParticle,
        initializeParticleGPU:
          module.initializeParticleGPU === Module.prototype.initializeParticleGPU
            ? undefined
            : module.initializeParticleGPU,
        condition: module.condition,
        conditionGPU: module.conditionGPU,
        modifyGPU: module.modifyGPU,
        useOctree: module.useOctree,
        octreeOptions: module.octreeOptions,
        useSpatialGrid: module.useSpatialGrid,
        spatialGridOptions: module.spatialGridOptions,
      });
      return `new Module(${this.serializeFunction(module._modify)}, ${options})`;
    }

    const runtime = module;
    const args =
      runtime.options !== undefined
        ? this.serializeValue({
            ...runtime.options,
            ...this.getLODOptions(runtime),
            tags: runtime.tags,
          })
        : this.serializeValue(this.getSerializableRuntimeOptions(runtime));
    return `new ${module.constructor.name}(${args})`;
  }

  serializeRenderer(renderer, useReference = true) {
    if (useReference && this.surfaceReferences?.has(renderer)) return this.surfaceReferences.get(renderer);
    if (renderer instanceof SurfaceRenderer) {
      const materialOptions = this.serializeMaterialOptions(renderer.material, true);
      const constructor = renderer.material instanceof SurfaceRenderer.LiquidMaterial
        ? 'SurfaceRenderer.LiquidMaterial' : `THREE.${renderer.material.type}`;
      const material = `new ${constructor}(${materialOptions})`;
      return `new SurfaceRenderer(${this.serializeValue({
        material: this.rawCode(material),
        bounds: renderer.bounds,
        voxelSize: renderer.voxelSize,
        extraction: renderer.extraction,
        particleRadius: renderer.particleRadius,
        influenceRadius: renderer.influenceRadius,
        anisotropy: renderer.anisotropy,
        anisotropyMinNeighbors: renderer.anisotropyMinNeighbors,
        anisotropyMaxStretch: renderer.anisotropyMaxStretch,
        anisotropyRadius: renderer.anisotropyRadius,
        dropletSupportMin: renderer.dropletSupportMin,
        dropletSupportMax: renderer.dropletSupportMax,
        fieldSmoothingIterations: renderer.fieldSmoothingIterations,
        fieldSmoothing: renderer.fieldSmoothing,
        fieldClosing: renderer.fieldClosing,
        flowSmoothing: renderer.flowSmoothing,
        velocityDetailRange: renderer.velocityDetailRange,
        deformationDetailRange: renderer.deformationDetailRange,
        vorticityDetailRange: renderer.vorticityDetailRange,
        isoLevel: renderer.isoLevel,
        maxActiveBricks: renderer.maxActiveBricks,
        maxTriangles: renderer.maxTriangles,
        smoothingIterations: renderer.smoothingIterations,
        smoothingStrength: renderer.smoothingStrength,
        spatialGridOptions: renderer.spatialGridOptions,
        particleColors: renderer.particleColors,
        castShadow: renderer.castShadow,
        receiveShadow: renderer.receiveShadow,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
      })})`;
    }
    if (renderer instanceof VolumeRenderer) {
      return `new VolumeRenderer(${this.serializeValue({
        lightingGridOptions: renderer.lightingGridOptions,
        emissive: renderer.emissive,
        emissiveByTemperature: renderer.emissiveByTemperature,
        emissiveByDensity: renderer.emissiveByDensity,
        emissiveBySpeed: renderer.emissiveBySpeed,
        colorByTemperature: renderer.colorByTemperature,
        opacityByTemperature: renderer.opacityByTemperature,
        colorByDensity: renderer.colorByDensity,
        colorBySpeed: renderer.colorBySpeed,
        opacityBySpeed: renderer.opacityBySpeed,
        colorByVorticity: renderer.colorByVorticity,
        opacityByVorticity: renderer.opacityByVorticity,
        temperatureRange: renderer.temperatureRange,
        speedRange: renderer.speedRange,
        vorticityRange: renderer.vorticityRange,
        color: renderer.color,
        opacity: renderer.opacity,
        threshold: renderer.threshold,
        range: renderer.range,
        steps: renderer.steps,
        renderOrder: renderer.renderOrder,
        depthTest: renderer.depthTest,
        emptySpaceSkipping: renderer.emptySpaceSkipping,
        dynamicResolution: renderer.dynamicResolution,
        downsample: renderer.downsample,
        jitter: renderer.jitter,
        stepSizeMultiplier: renderer.stepSizeMultiplier,
        jitterStrength: renderer.jitterStrength,
        jitterSeed: renderer.jitterSeed,
        anisotropy: renderer.anisotropy,
        shadowQuality: renderer.shadowQuality,
        interpolation: renderer.interpolation,
        samplesPerVoxel: renderer.samplesPerVoxel,
        adaptiveStepping: renderer.adaptiveStepping,
        adaptiveStepThreshold: renderer.adaptiveStepThreshold,
        adaptiveStepFactor: renderer.adaptiveStepFactor,
        transmittanceThreshold: renderer.transmittanceThreshold,
        sceneDepthClipping: renderer.sceneDepthClipping,
        sceneDepthBias: renderer.sceneDepthBias,
        softParticles: renderer.softParticles,
        softParticleDistance: renderer.softParticleDistance,
        densityGain: renderer.densityGain,
        densityMapping: renderer.densityMapping,
        minDensity: renderer.minDensity,
        maxDensity: renderer.maxDensity,
        densityCurve: renderer.densityCurve,
        densityNoiseStrengthByTemperature: renderer.densityNoiseStrengthByTemperature,
        densityNoiseContrastByTemperature: renderer.densityNoiseContrastByTemperature,
        densityNoiseFrequencyByTemperature: renderer.densityNoiseFrequencyByTemperature,
        densityNoiseStrength: renderer.densityNoiseStrength,
        densityNoiseContrast: renderer.densityNoiseContrast,
        densityNoiseFrequency: renderer.densityNoiseFrequency,
        densityNoiseSpeed: renderer.densityNoiseSpeed,
        densityNoiseOctaves: renderer.densityNoiseOctaves,
        densityNoiseCacheResolution: renderer.densityNoiseCacheResolution,
        densityNoiseStretch: renderer.densityNoiseStretch,
        densityNoiseStretchByTemperature: renderer.densityNoiseStretchByTemperature,
        densityNoiseStretchByDensity: renderer.densityNoiseStretchByDensity,
        densityNoiseStretchBySpeed: renderer.densityNoiseStretchBySpeed,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
      })})`;
    }

    if (renderer instanceof DecalRenderer) {
      // Serialize each complete template so correlated maps survive a preset round trip.
      const materials = [renderer.material]
        .flat()
        .map(material => `new THREE.${material.type}(${this.serializeMaterialOptions(material, true)})`);
      const material = Array.isArray(renderer.material) ? `[${materials.join(', ')}]` : materials[0];
      const options = {
        materialIndex: renderer.materialIndex,
        warp: renderer.warp,
        inheritMaterial: renderer.inheritMaterial,
        unionCoverage: renderer.unionCoverage,
        minDistance: renderer.minDistance,
        rateOverDistance: renderer.rateOverDistance,
        surfaceLossPolicy: this.rawCode(`SurfaceLossPolicy.${Object.keys(SurfaceLossPolicy)
          .find(key => SurfaceLossPolicy[key] === renderer.surfaceLossPolicy) ?? 'Destroy'}`),
        duplicateDistance: renderer.duplicateDistance,
        duplicateInterval: renderer.duplicateInterval,
        direction: renderer.direction,
        hitSelection: renderer.hitSelection,
        maxHits: renderer.maxHits,
        maxDistance: renderer.maxDistance,
        depth: renderer.depth,
        offset: renderer.offset,
        size: renderer.size,
        rotation: renderer.rotation,
        color: renderer.color,
        lifetime: renderer.lifetime,
        opacity: renderer.opacity,
        inheritColor: renderer.inheritColor,
        inheritScale: renderer.inheritScale,
        inheritAlpha: renderer.inheritAlpha,
        distanceAffectsOpacity: renderer.distanceAffectsOpacity,
        distanceAffectsSize: renderer.distanceAffectsSize,
        maxDecals: renderer.maxDecals,
        onSpawn: renderer.onSpawn,
        onCollision: renderer.onCollision,
        impulseThreshold: renderer.impulseThreshold,
        impulseAffectsSize: renderer.impulseAffectsSize,
        impulseAffectsOpacity: renderer.impulseAffectsOpacity,
        impulseAffectsLifetime: renderer.impulseAffectsLifetime,
        emissionTags: renderer.emissionTags,
        onEvent: renderer.parameterEvents,
        events: renderer.events,
        eventScope: renderer.eventScope,
        onDeath: renderer.onDeath,
        continuousRate: renderer.continuousRate,
        ratio: renderer.ratio,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
      };
      // Built-in selectors need their public name, not their method source text.
      for (const name of ['Nearest', 'Farthest', 'All']) {
        if (options.hitSelection === DecalRenderer[name]) {
          options.hitSelection = this.rawCode(`DecalRenderer.${name}`);
        }
      }
      return `new DecalRenderer(${material}, ${this.serializeValue(options)})`;
    }
    if (renderer instanceof AudioRenderer) {
      const options = {
        loop: renderer.loop,
        onSpawn: renderer.onSpawn,
        onDeath: renderer.onDeath,
        onCollision: renderer.onCollision,
        onEvent: renderer.parameterEvents,
        events: renderer.events,
        eventScope: renderer.eventScope,
        maxClips: renderer.maxClips,
        shouldPlay: renderer.shouldPlay,
        gpuInterpolationRate: renderer.gpuInterpolationRate,
        ratio: renderer.ratio,
        collisionRatio: renderer.collisionRatio,
        pitch: renderer.pitch,
        volume: renderer.volume,
        highPass: renderer.highPass,
        lowPass: renderer.lowPass,
        sizeAffectsPitch: renderer.sizeAffectsPitch,
        sizeAffectsVolume: renderer.sizeAffectsVolume,
        sizeAffectsHighPass: renderer.sizeAffectsHighPass,
        sizeAffectsLowPass: renderer.sizeAffectsLowPass,
        alphaAffectsPitch: renderer.alphaAffectsPitch,
        alphaAffectsVolume: renderer.alphaAffectsVolume,
        alphaAffectsHighPass: renderer.alphaAffectsHighPass,
        alphaAffectsLowPass: renderer.alphaAffectsLowPass,
        speedAffectsPitch: renderer.speedAffectsPitch,
        speedAffectsVolume: renderer.speedAffectsVolume,
        speedAffectsHighPass: renderer.speedAffectsHighPass,
        speedAffectsLowPass: renderer.speedAffectsLowPass,
        depthAffectsPitch: renderer.depthAffectsPitch,
        depthAffectsVolume: renderer.depthAffectsVolume,
        depthAffectsHighPass: renderer.depthAffectsHighPass,
        depthAffectsLowPass: renderer.depthAffectsLowPass,
        dopplerEffect: renderer.dopplerEffect,
        impulseAffectsPitch: renderer.impulseAffectsPitch,
        impulseAffectsVolume: renderer.impulseAffectsVolume,
        impulseAffectsHighPass: renderer.impulseAffectsHighPass,
        impulseAffectsLowPass: renderer.impulseAffectsLowPass,
        impulseThreshold: renderer.impulseThreshold,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
      };

      if (renderer.sound?.length) {
        options.sound = this.rawCode(this.serializeAudioBuffers(renderer.sound));
      }

      if (renderer.onCollisionSound?.length) {
        options.onCollisionSound = this.rawCode(this.serializeAudioBuffers(renderer.onCollisionSound));
      }

      if (renderer.onSpawnSound?.length) {
        options.onSpawnSound = this.rawCode(this.serializeAudioBuffers(renderer.onSpawnSound));
      }

      if (renderer.onDeathSound?.length) {
        options.onDeathSound = this.rawCode(this.serializeAudioBuffers(renderer.onDeathSound));
      }

      return `new AudioRenderer(${this.serializeValue(options)})`;
    }
    if (renderer instanceof SpriteRenderer) {
      const texture = this.serializeResourceTree(
        renderer.textureSource,
        value => typeof value === 'string' || value?.isTexture,
        value =>
          typeof value === 'string'
            ? (this.textureReference(value) ?? JSON.stringify(value))
            : this.serializeTexture(value),
      );
      const options = this.serializeValue({
        fps: renderer.fps,
        textureIndex: renderer.textureIndex,
        materialCopySampleMode: renderer.materialCopySampleMode,
        billboard: renderer.billboard,
        sizeAttenuation: renderer.sizeAttenuation,
        tileSize: renderer.tileSize,
        tileMargin: renderer.tileMargin,
        gridSize: renderer.gridSize,
        frames: renderer.frames,
        castShadow: renderer.castShadow,
        softParticleDistance: renderer.softParticleDistance,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
        alphaMap: renderer.alphaMap ? this.rawCode(this.serializeTexture(renderer.alphaMap)) : undefined,
        material: renderer.materialType,
        materialOptions: renderer.materialOptions,
      });
      return `new SpriteRenderer(${texture}, ${options})`;
    }
    if (renderer instanceof LightRenderer) {
      return `new LightRenderer(${this.serializeValue({
        brightness: renderer.brightness,
        rangeMultiplier: renderer.rangeMultiplier,
        groupingRadius: renderer.groupingRadius,
        allocation: renderer.allocation,
        decay: renderer.decay,
        count: renderer.count,
        ratio: renderer.ratio,
        inheritParticleColor: renderer.inheritParticleColor,
        sizeAffectsRange: renderer.sizeAffectsRange,
        alphaAffectsIntensity: renderer.alphaAffectsIntensity,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
        color: renderer.color,
        distance: renderer.distance,
        power: renderer.power,
      })})`;
    }
    if (renderer instanceof MeshRenderer) {
      return `new MeshRenderer(${this.serializeValue({
        mesh: this.rawCode(
          this.serializeResourceTree(
            renderer.meshSource,
            value => value?.isMesh || value?.isBufferGeometry,
            value => this.serializeMesh(value.isMesh ? value : new THREE.Mesh(value, renderer.mesh.material)),
          ),
        ),
        meshIndex: renderer.meshIndex,
        maxParticles: renderer.maxParticles,
        materialCopySampleMode: renderer.materialCopySampleMode,
        castShadow: renderer.castShadow,
        receiveShadow: renderer.receiveShadow,
        ...this.getLODOptions(renderer, true, true),
        tags: renderer.tags,
      })})`;
    }
    if (renderer instanceof TrailRenderer) {
      const lodOptions = this.serializeLODOptions(renderer, true, true);
      return [
        'new TrailRenderer({',
        `  mode: ${this.serializeValue(renderer.mode)},`,
        `  ratio: ${this.serializeValue(renderer.ratio)},`,
        `  lifetime: ${this.serializeValue(renderer.lifetime)},`,
        `  minimumVertexDistance: ${this.serializeValue(renderer.minimumVertexDistance)},`,
        `  dieWithParticles: ${this.serializeValue(renderer.dieWithParticles)},`,
        `  ribbonCount: ${this.serializeValue(renderer.ribbonCount)},`,
        `  textureMode: ${this.serializeValue(renderer.textureMode)},`,
        `  textureStretch: ${this.serializeValue(renderer.textureStretch)},`,
        `  width: ${this.serializeValue(renderer.width)},`,
        `  widthOverTrail: ${this.serializeValue(renderer.widthOverTrail)},`,
        `  sizeAffectsWidth: ${this.serializeValue(renderer.sizeAffectsWidth)},`,
        `  sizeAffectsLifetime: ${this.serializeValue(renderer.sizeAffectsLifetime)},`,
        `  inheritParticleColor: ${this.serializeValue(renderer.inheritParticleColor)},`,
        `  castShadow: ${this.serializeValue(renderer.castShadow)},`,
        `  receiveShadow: ${this.serializeValue(renderer.receiveShadow)},`,
        ...lodOptions,
        `  tags: ${this.serializeValue(renderer.tags)},`,
        `  colorOverLifetime: ${this.serializeValue(renderer.colorOverLifetime)},`,
        `  colorOverTrail: ${this.serializeValue(renderer.colorOverTrail)},`,
        `  materialOptions: ${this.serializeMaterialOptions(renderer.material)},`,
        '})',
      ].join('\n');
    }
    return `new ${renderer.constructor.name}(${this.serializeValue(this.getSerializableRuntimeOptions(renderer))})`;
  }

  getFluidPressureOptions(module) {
    return Object.fromEntries([
      'pressureIterations', 'pressureSolver', 'multigrid', 'pressureMinIterations',
      'pressureMaxIterations', 'pressureTolerance', 'pressureWarmStart',
      'adaptiveTimestep', 'cfl', 'maxFluidSubsteps',
    ].filter(key => key in module).map(key => [key, module[key]]));
  }

  getLODOptions(target) {
    const options = {};
    // Keep filtering/grouping controls when exporting any renderer, not just lights.
    for (const key of ['count', 'ratio', 'groupingRadius', 'condition', 'conditionGPU']) {
      if (key in target) options[key] = target[key];
    }
    if (target instanceof DecalRenderer) {
      options.count = Object.getOwnPropertyDescriptor(Renderer.prototype, 'count').get.call(target);
    }
    if ('materialComposite' in target) {
      options.materialComposite = target.materialComposite;
      options.materialCompositeGPU = target.materialCompositeGPU;
      if (target.textureCopyQuality !== 1) options.textureCopyQuality = target.textureCopyQuality;
      if (target.atlasOptions && Object.keys(target.atlasOptions).length) {
        options.atlasOptions = target.atlasOptions;
      }
    }
    if (target.lod) options.lod = target.lod;
    if (target.children) options.children = target.children;
    if (target.generateChildren === false) options.generateChildren = false;
    if (target.compensation && target.compensation !== 'none') options.compensation = target.compensation;
    return options;
  }

  serializeLODOptions(target, includeCount = false, includeSize = false) {
    return Object.entries(this.getLODOptions(target, includeCount, includeSize)).map(
      ([key, value]) => `  ${key}: ${this.serializeValue(value)},`,
    );
  }

  getSerializableRuntimeOptions(target) {
    const hidden = new Set(['executionContext', 'gpuExecutionContext']);
    return Object.fromEntries(Object.entries(target).filter(([key]) => !key.startsWith('_') && !hidden.has(key)));
  }

  serializeResourceTree(value, isLeaf, serializeLeaf) {
    if (isLeaf(value)) return serializeLeaf(value);
    if (Array.isArray(value)) {
      return `[${value.map(child => this.serializeResourceTree(child, isLeaf, serializeLeaf)).join(', ')}]`;
    }
    return `{ ${Object.entries(value)
      .map(([tag, child]) => `${this.serializeKey(tag)}: ${this.serializeResourceTree(child, isLeaf, serializeLeaf)}`)
      .join(', ')} }`;
  }

  serializeMesh(mesh) {
    const geometry = mesh.geometry;
    const geometryCtor = geometry.type;
    const params = geometry.parameters;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const geometryExpression = params
      ? `new THREE.${geometryCtor}(${Object.values(params)
          .map(value => this.serializeValue(value))
          .join(', ')})`
      : `new THREE.BufferGeometryLoader().parse(${JSON.stringify(geometry.toJSON())})`;
    const expressions = materials.map(material =>
      material
        ? `new THREE.${material.type}(${this.serializeMaterialOptions(material, true)})`
        : 'new THREE.MeshStandardMaterial()',
    );
    const materialExpression = Array.isArray(mesh.material) ? `[${expressions.join(', ')}]` : expressions[0];
    return `new THREE.Mesh(${geometryExpression}, ${materialExpression})`;
  }

  serializeMaterialOptions(material, loadTextures = false) {
    if (!material) {
      return '{}';
    }

    const options = {};

    if (loadTextures) {
      for (const key of ['map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
        const texture = material[key];
        if (!texture) continue;
        options[key] = this.rawCode(
          `Object.assign(new THREE.TextureLoader().load(${this.serializeTexture(texture)}), ` +
            `{ colorSpace: ${this.serializeValue(texture.colorSpace)}, channel: ${texture.channel} })`,
        );
      }
      if (material.normalMap) options.normalScale = material.normalScale;
    } else if (material.map) {
      options.map = this.rawCode(this.serializeTexture(material.map));
    }

    if (material.color) {
      options.color = material.color;
    }

    if (material.opacity !== undefined && material.opacity !== 1) {
      options.opacity = material.opacity;
    }

    if (material.transparent) {
      options.transparent = true;
    }

    if (material.wireframe) {
      options.wireframe = true;
    }

    if (material.roughness !== undefined) {
      options.roughness = material.roughness;
    }

    if (material.metalness !== undefined) {
      options.metalness = material.metalness;
    }

    if (material instanceof SurfaceRenderer.LiquidMaterial) options.flow = material.flow;

    // Physical water controls must survive demo code export alongside base shading.
    for (const key of ['transmission', 'thickness', 'ior', 'attenuationDistance', 'attenuationColor']) {
      if (material[key] !== undefined) options[key] = material[key];
    }

    if (material.emissive) {
      options.emissive = material.emissive;
    }

    if (material.emissiveIntensity !== undefined && material.emissiveIntensity !== 1) {
      options.emissiveIntensity = material.emissiveIntensity;
    }

    if (material.side !== undefined && material.side !== THREE.FrontSide) {
      options.side = material.side;
    }

    if (!material.depthWrite) {
      options.depthWrite = false;
    }

    return this.serializeValue(options);
  }

  serializeTexture(texture) {
    const source = this.textureSource(texture);
    const reference = this.textureReference(source);
    return (
      reference ??
      (source !== undefined
        ? JSON.stringify(source)
        : `undefined /* texture ${this.serializeComment(texture?.name || texture?.uuid)} must be supplied manually */`)
    );
  }

  serializeAudioBuffers(buffers) {
    const values = buffers.map(buffer => {
      const source = this.audioBufferSource(buffer);

      return source
        ? `await new THREE.AudioLoader().loadAsync(${JSON.stringify(source)})`
        : `undefined /* audio clip ${this.serializeComment(this.audioBufferLabel(buffer))}` +
          ' must be supplied manually */';
    });

    return values.length === 1 ? values[0] : `[\n${values.map(value => `  ${value},`).join('\n')}\n]`;
  }

  audioBufferSource(buffer) {
    return buffer?.[AUDIO_BUFFER_SOURCE_KEY]?.url;
  }

  audioBufferLabel(buffer) {
    const source = buffer?.[AUDIO_BUFFER_SOURCE_KEY];
    return source?.name || source?.url || `${buffer?.duration?.toFixed?.(2) ?? '?'}s clip`;
  }

  setAudioBufferSource(buffer, url, name = url) {
    if (!buffer) return buffer;

    Object.defineProperty(buffer, AUDIO_BUFFER_SOURCE_KEY, {
      value: { url, name },
      configurable: true,
    });

    return buffer;
  }

  textureReference(source) {
    if (source === undefined) return undefined;

    const references = {
      'Textures.Default': Textures.Default,
      'Textures.Circle': Textures.Circle,
      'Textures.Simple': Textures.Simple,
    };

    return Object.entries(references).find(([, value]) => value === source)?.[0];
  }

  resourceTreeUsesBuiltInTexture(value) {
    if (typeof value === 'string') return Boolean(this.textureReference(value));
    if (value?.isTexture) return Boolean(this.textureReference(this.textureSource(value)));
    return Object.values(value ?? {}).some(child => this.resourceTreeUsesBuiltInTexture(child));
  }

  rendererUsesBuiltInTexture(renderer) {
    if (renderer instanceof SpriteRenderer) {
      return Boolean(
        this.resourceTreeUsesBuiltInTexture(renderer.textureSource) ||
          this.textureReference(this.textureSource(renderer.alphaMap)),
      );
    }

    if (renderer instanceof TrailRenderer || renderer instanceof DecalRenderer) {
      return [renderer.material]
        .flat()
        .some(material =>
          ['map', 'alphaMap', 'normalMap', 'aoMap'].some(key =>
            Boolean(this.textureReference(this.textureSource(material?.[key]))),
          ),
        );
    }

    return false;
  }

  rawCode(code) {
    return { [RAW_CODE]: code };
  }

  textureSource(texture) {
    const image = texture?.image;
    return image?.currentSrc || image?.src || undefined;
  }

  serializeValue(value, seen = new WeakSet()) {
    if (value?.[RAW_CODE]) return value[RAW_CODE];
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'function') return this.serializeFunction(value);
    if (value instanceof THREE.Matrix4 || value?.isMatrix4)
      return `new THREE.Matrix4().fromArray(${JSON.stringify(value.elements)})`;
    if (value instanceof THREE.Vector3 || value?.isVector3)
      return `new THREE.Vector3(${value.x}, ${value.y}, ${value.z})`;
    if (value instanceof THREE.Box3 || value?.isBox3)
      return `new THREE.Box3(${this.serializeValue(value.min, seen)}, ${this.serializeValue(value.max, seen)})`;
    if (value instanceof THREE.Vector2 || value?.isVector2) return `new THREE.Vector2(${value.x}, ${value.y})`;
    if (value instanceof THREE.Color || value?.isColor)
      return `new THREE.Color(${JSON.stringify(`#${value.getHexString()}`)})`;
    if (value instanceof THREE.Euler || value?.isEuler)
      return `new THREE.Euler(${value.x}, ${value.y}, ${value.z}, ${JSON.stringify(value.order)})`;
    if (Array.isArray(value)) {
      return `[${value.map(item => this.serializeValue(item, seen)).join(', ')}]`;
    }
    if (value instanceof Set) {
      return `new Set([${Array.from(value)
        .map(item => this.serializeValue(item, seen))
        .join(', ')}])`;
    }
    if (typeof value === 'object') {
      if (seen.has(value)) return 'undefined /* circular reference */';
      seen.add(value);
      const entries = Object.entries(value)
        .filter(([key]) => !key.startsWith('_'))
        .map(([key, item]) => `${this.serializeKey(key)}: ${this.serializeValue(item, seen)}`);
      seen.delete(value);
      return `{ ${entries.join(', ')} }`;
    }
    return 'undefined';
  }

  serializeFunction(value) {
    const curve = serializeCurve(value);
    if (curve) {
      this.usesCurves = true;
      return curve;
    }
    let source = value.toString();
    // Object-method shorthand needs a function expression when emitted as a property value.
    if (/^(?:async\s+)?[\w$]+\s*\([^)]*\)\s*\{/.test(source) && !/^(?:async\s+)?function\b/.test(source)) {
      source = source.replace(/^(async\s+)?/, '$1function ');
    }
    if (/\bEasing\./.test(source)) {
      this.usesEasing = true;
    }
    // Preserve standalone TSL references used by shader callbacks in generated demo code.
    for (const name of Object.keys(TSL)) {
      if (new RegExp(String.raw`(?<![.\w$])${name}\s*[.(]`).test(source)) this.tslImports?.add(name);
    }
    return source;
  }

  serializeKey(key) {
    if (key === '__proto__') return '["__proto__"]';
    return /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
  }

  serializeComment(value) {
    // JSON quotes protect string literals; block comments also need their closing delimiter neutralized.
    return JSON.stringify(value)?.replaceAll('*/', '* /');
  }

  emissionSourceName(source) {
    if (source === EmissionSource.Surface) return 'Surface';
    if (source === EmissionSource.Vertices) return 'Vertices';
    return 'Volume';
  }

  indent(value, spaces) {
    if (!value) return '';
    const prefix = ' '.repeat(spaces);
    return value
      .split('\n')
      .map(line => `${prefix}${line}`)
      .join('\n');
  }
  // -------------------------------------------------------------------------
  // Display helpers / styles
  // -------------------------------------------------------------------------
}
