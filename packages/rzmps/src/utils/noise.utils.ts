import * as THREE from 'three';
import type { Node } from 'three/webgpu';
import type GPUNoiseCache from './gpu/GPUNoiseCache';
import { float, floor, fract, mix, vec3, vec4 } from 'three/tsl';
import { simplex3, simplex4 } from './noise/simplex.utils';
import { simplex3GPU, simplex4GPU } from './noise/simplexGPU.utils';
import { simplexDifferential } from './noise/simplexDifferential.utils';
import { simplexDifferentialGPU } from './noise/simplexDifferentialGPU.utils';
import { SimplexOutput } from './noise/simplex.types';
import noiseOctaves from './noise/noiseOctaves';

export interface NoiseSettings {
  octaves: number;
  frequency: number;
  lacunarity: number;
  persistence: number;
  time: number;
  offset: THREE.Vector3;
  /** Optional prepared GPU base-noise cache. CPU noise remains procedural. */
  cache?: GPUNoiseCache;
}

export interface ParticleNoiseValues {
  noise: number;
  noise4d: number;
}

export interface GPUParticleNoiseValues {
  noise: Node<'float'>;
  noise4d: Node<'float'>;
}

/** Static 3D and independently evolving 4D simplex; their values need not agree at time zero. */
export function generateParticleNoise(position: THREE.Vector3, settings: NoiseSettings): ParticleNoiseValues {
  return { noise: sampleCPU(position, settings, false), noise4d: sampleCPU(position, settings, true) };
}

export function generateParticleNoise4D(position: THREE.Vector3, settings: NoiseSettings): number {
  return sampleCPU(position, settings, true);
}

export function generateGPUParticleNoise(position: Node<'vec3'>, settings: NoiseSettings,
  time?: Node<'float'>): GPUParticleNoiseValues {
  let spatial: Node<'float'> | undefined, evolving: Node<'float'> | undefined;
  // Do not construct unused fields or emit their temporaries into the caller's TSL stack.
  return {
    get noise() { return spatial ??= sampleGPU(position, settings); },
    get noise4d() { return evolving ??= sampleGPU(position, settings, time ?? float(settings.time)); },
  };
}

export function generateGPUParticleNoise4D(position: Node<'vec3'>, settings: NoiseSettings,
  time?: Node<'float'>): Node<'float'> {
  return sampleGPU(position, settings, time ?? float(settings.time));
}

function sampleCPU(position: THREE.Vector3, settings: NoiseSettings, evolving: boolean): number {
  const plan = noiseOctaves(settings);
  const x = Math.fround(position.x + settings.offset.x), y = Math.fround(position.y + settings.offset.y);
  const z = Math.fround(position.z + settings.offset.z), time = Math.fround(settings.time);
  if (plan.frequencies.length === 1) {
    const frequency = Math.fround(plan.frequencies[0]);
    const px = Math.fround(x * frequency), py = Math.fround(y * frequency), pz = Math.fround(z * frequency);
    const value = evolving ? simplex4(px, py, pz, time) : simplex3(px, py, pz);
    return Math.min(1, Math.max(0, value * 0.5 + 0.5));
  }

  let value = 0;
  for (let octave = 0; octave < plan.frequencies.length; octave++) {
    const amplitude = plan.amplitudes[octave];
    if (amplitude === 0) continue;
    const frequency = Math.fround(plan.frequencies[octave]);
    const px = Math.fround(x * frequency), py = Math.fround(y * frequency), pz = Math.fround(z * frequency);
    value += amplitude * (evolving ? simplex4(px, py, pz, time) : simplex3(px, py, pz));
  }
  return Math.min(1, Math.max(0, value * plan.normalization * 0.5 + 0.5));
}

function sampleGPU(position: Node<'vec3'>, settings: NoiseSettings, time?: Node<'float'>): Node<'float'> {
  const plan = noiseOctaves(settings);
  const point = position.add(vec3(settings.offset)).toVar();
  const cached = settings.cache ? cachedSampler(settings.cache, time) : undefined;
  let value: Node<'float'> | undefined;
  for (let octave = 0; octave < plan.frequencies.length; octave++) {
    const amplitude = plan.amplitudes[octave];
    if (amplitude === 0) continue;
    const p = point.mul(plan.frequencies[octave]);
    const noise = cached ? cached(p) : time ? simplex4GPU(vec4(p, time)) : simplex3GPU(p);
    const weighted = amplitude === 1 ? noise : noise.mul(amplitude);
    value = value ? value.add(weighted) : weighted;
  }
  return (value ?? float(0)).mul(plan.normalization * 0.5).add(0.5).clamp(0, 1);
}

/** A finite 3D cache retains smoothly blended temporal slices; procedural evolution is genuine 4D. */
function cachedSampler(cache: GPUNoiseCache, time?: Node<'float'>): (position: Node<'vec3'>) => Node<'float'> {
  if (!time) return position => cache.sample(position);
  const slice = floor(time).toVar(), t = fract(time).toVar();
  const blend = t.mul(t).mul(t).mul(t.mul(t.mul(6).sub(15)).add(10)).toVar();
  const offset = vec3(19.193, 73.719, 41.317);
  const first = offset.mul(slice).toVar(), second = offset.mul(slice.add(1)).toVar();
  return position => mix(cache.sample(position.add(first)), cache.sample(position.add(second)), blend);
}

export interface NoiseDerivative {
  /** Normalized scalar noise in [0,1]. */
  value: number;
  /** Analytic derivative with respect to world-space position, including octave frequency. */
  gradient: THREE.Vector3;
}

export interface GPUNoiseDerivative {
  value: Node<'float'>;
  gradient: Node<'vec3'>;
}

/** Three decorrelated [0,1] channels sharing one lattice. Null time selects static 3D; default is settings.time.
 * Vector/differential/flow helpers are procedural, independent of the optional scalar texture cache.
 */
export function generateParticleNoiseVector(position: THREE.Vector3, settings: NoiseSettings,
  time: number | null = settings.time, target = new THREE.Vector3()): THREE.Vector3 {
  const result = sampleDifferentialCPU(position, settings, time, SimplexOutput.Vector);
  return target.set(result.x, result.y, result.z).multiplyScalar(0.5).addScalar(0.5).clampScalar(0, 1);
}

/** GPU counterpart of generateParticleNoiseVector; null selects 3D and omitted time uses settings.time. */
export function generateGPUParticleNoiseVector(position: Node<'vec3'>, settings: NoiseSettings,
  time: Node<'float'> | null = float(settings.time)): Node<'vec3'> {
  return sampleDifferentialGPU(position, settings, time, SimplexOutput.Vector).xyz.mul(0.5).add(0.5).clamp(0, 1);
}

/** Analytic spatial derivatives of normalized noise. No finite differences or derivatives of time are evaluated. */
export function generateParticleNoiseDerivative(position: THREE.Vector3, settings: NoiseSettings,
  time: number | null = settings.time, target: NoiseDerivative = { value: 0, gradient: new THREE.Vector3() }
): NoiseDerivative {
  const result = sampleDifferentialCPU(position, settings, time, SimplexOutput.Derivative);
  const value = result.w * 0.5 + 0.5;
  target.value = Math.min(1, Math.max(0, value));
  target.gradient.set(result.x, result.y, result.z).multiplyScalar(value > 0 && value < 1 ? 0.5 : 0);
  return target;
}

/** Analytic GPU derivative; requesting it does not add work to ordinary scalar sampling. */
export function generateGPUParticleNoiseDerivative(position: Node<'vec3'>, settings: NoiseSettings,
  time: Node<'float'> | null = float(settings.time)): GPUNoiseDerivative {
  const result = sampleDifferentialGPU(position, settings, time, SimplexOutput.Derivative).toVar();
  const value = result.w.mul(0.5).add(0.5).toVar();
  return { value: value.clamp(0, 1), gradient: result.xyz.mul(value.greaterThan(0).and(value.lessThan(1))
    .select(float(0.5), float(0))) };
}

/** Divergence-free curl of the unclamped three-channel potential.
 * Output is signed, not clamped or unit-normalized.
 * Settings must be spatially constant; spatially varying strength/frequency or vector normalization can add divergence.
 */
export function generateParticleCurlNoise(position: THREE.Vector3, settings: NoiseSettings,
  time: number | null = settings.time, target = new THREE.Vector3()): THREE.Vector3 {
  const value = sampleDifferentialCPU(position, settings, time, SimplexOutput.Curl);
  return target.set(value.x, value.y, value.z).multiplyScalar(0.5);
}

/** GPU counterpart of generateParticleCurlNoise, sharing geometry, hashes and analytic corner derivatives. */
export function generateGPUParticleCurlNoise(position: Node<'vec3'>, settings: NoiseSettings,
  time: Node<'float'> | null = float(settings.time)): Node<'vec3'> {
  return sampleDifferentialGPU(position, settings, time, SimplexOutput.Curl).xyz.mul(0.5);
}

/** Divergence-free weighted sum of per-octave gradient crosses (bitangent noise).
 * Output is not unit-normalized; world-space frequency enters quadratically. Null time selects static 3D.
 */
export function generateParticleBitangentNoise(position: THREE.Vector3, settings: NoiseSettings,
  time: number | null = settings.time, target = new THREE.Vector3()): THREE.Vector3 {
  const result = sampleDifferentialCPU(position, settings, time, SimplexOutput.Bitangent);
  return target.set(result.x, result.y, result.z).multiplyScalar(0.25);
}

/** GPU counterpart of generateParticleBitangentNoise, sharing both gradient fields' geometry and hashes. */
export function generateGPUParticleBitangentNoise(position: Node<'vec3'>, settings: NoiseSettings,
  time: Node<'float'> | null = float(settings.time)): Node<'vec3'> {
  return sampleDifferentialGPU(position, settings, time, SimplexOutput.Bitangent).xyz.mul(0.25);
}

function sampleDifferentialCPU(position: THREE.Vector3, settings: NoiseSettings, time: number | null,
  mode: SimplexOutput): THREE.Vector4 {
  const plan = noiseOctaves(settings), result = new THREE.Vector4(0, 0, 0, 0), corner = new THREE.Vector4();
  const x = Math.fround(position.x + settings.offset.x), y = Math.fround(position.y + settings.offset.y);
  const z = Math.fround(position.z + settings.offset.z);
  for (let octave = 0; octave < plan.frequencies.length; octave++) {
    if (plan.amplitudes[octave] === 0) continue;
    const frequency = Math.fround(plan.frequencies[octave]);
    simplexDifferential(Math.fround(x * frequency), Math.fround(y * frequency), Math.fround(z * frequency),
      time === null ? null : Math.fround(time), mode, corner);
    if (mode !== SimplexOutput.Vector) {
      const scale = mode === SimplexOutput.Bitangent ? frequency * frequency : frequency;
      corner.x *= scale; corner.y *= scale; corner.z *= scale;
    }
    result.addScaledVector(corner, plan.amplitudes[octave]);
  }
  return result.multiplyScalar(plan.normalization);
}

function sampleDifferentialGPU(position: Node<'vec3'>, settings: NoiseSettings, time: Node<'float'> | null,
  mode: SimplexOutput): Node<'vec4'> {
  const plan = noiseOctaves(settings), point = position.add(vec3(settings.offset)).toVar();
  let result: Node<'vec4'> = vec4(0);
  for (let octave = 0; octave < plan.frequencies.length; octave++) {
    const amplitude = plan.amplitudes[octave];
    if (amplitude === 0) continue;
    const frequency = plan.frequencies[octave];
    let value = simplexDifferentialGPU(point.mul(frequency), time, mode);
    if (mode !== SimplexOutput.Vector) {
      const scale = mode === SimplexOutput.Bitangent ? frequency * frequency : frequency;
      value = value.mul(vec4(vec3(scale), 1));
    }
    result = result.add(value.mul(amplitude));
  }
  return result.mul(plan.normalization);
}
