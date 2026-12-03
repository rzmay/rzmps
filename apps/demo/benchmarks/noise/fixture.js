import * as noiseAPI from '@rzmps/rzmps';
import { simplexDifferentialGPU, simplexGradientGPU }
  from '../../../../packages/rzmps/src/utils/noise/simplexDifferentialGPU.utils';
import simplexLatticeGPU from '../../../../packages/rzmps/src/utils/noise/simplexLatticeGPU';
import { SimplexOutput } from '../../../../packages/rzmps/src/utils/noise/simplex.types';
import * as phase2Reference from './phase2Reference.utils';
import * as THREE from 'three';
import * as gpu from 'three/webgpu';
import * as tsl from 'three/tsl';
import { generateGPUParticleNoise, GPUNoiseCache } from '@rzmps/rzmps';

import { createSimplexGPU } from '../../../../packages/rzmps/src/utils/noise/simplexGPU.utils';
import { generateParticleNoise } from '../../../../packages/rzmps/src/utils/noise.utils';
import { simplex3, simplex4 } from '../../../../packages/rzmps/src/utils/noise/simplex.utils';
import { latticeHashGPU } from '../../../../packages/rzmps/src/utils/noise/hash.utils';

const renderer = new gpu.WebGPURenderer();
await renderer.init();
const { float, floor, fract, mix, vec3, mx_fractal_noise_float } = tsl;

// Historical reference stays in the internal benchmark, never in the production implementation.
function materialX(position, settings, evolving) {
  const sample = point => mx_fractal_noise_float(point, settings.octaves, settings.lacunarity, settings.persistence);
  let value;
  if (evolving) {
    const time = float(settings.time), slice = floor(time), t = fract(time);
    const blend = t.mul(t).mul(t).mul(t.mul(t.mul(6).sub(15)).add(10));
    const offset = vec3(19.193, 73.719, 41.317);
    value = mix(sample(position.add(offset.mul(slice))), sample(position.add(offset.mul(slice.add(1)))), blend);
  } else value = sample(position);
  let amplitude = 1, sum = 0;
  for (let i = 0; i < settings.octaves; i++) { sum += amplitude; amplitude *= settings.persistence; }
  return value.div(sum).mul(0.5).add(0.5).clamp(0, 1);
}
const permutationHash = tsl.Fn(([point]) => {
  const modulo = x => x.sub(floor(x.div(289)).mul(289));
  const permute = x => modulo(x.mul(34).add(10).mul(x));
  const p = modulo(tsl.vec4(point));
  return tsl.uint(permute(permute(permute(permute(p.w).add(p.z)).add(p.y)).add(p.x)));
}).setLayout({ name: 'benchmarkPermutation', type: 'uint', inputs: [{ name: 'point', type: 'ivec4' }] });
const permutation = createSimplexGPU(permutationHash, 'permutation');
const pcg = createSimplexGPU(latticeHashGPU, 'benchmarkPcg');
function legacyCache() {
  const cache = new GPUNoiseCache({ resolution: 64 });
  cache.node.dispose();
  const { Fn, int, ivec3, instanceIndex, textureStore, storageTexture, vec4, mx_noise_float } = tsl;
  const target = storageTexture(cache.texture), resolution = cache.resolution, period = cache.period;
  cache.node = Fn(() => {
    const c = ivec3(int(instanceIndex.mod(resolution)), int(instanceIndex.div(resolution).mod(resolution)),
      int(instanceIndex.div(resolution * resolution)));
    const uv = vec3(c).add(0.5).div(resolution), p = uv.mul(period);
    const fade = uv.mul(uv).mul(uv).mul(uv.mul(uv.mul(6).sub(15)).add(10));
    const sample = (x, y, z) => mx_noise_float(p.sub(vec3(x, y, z).mul(period)));
    const near = mix(mix(sample(0, 0, 0), sample(1, 0, 0), fade.x),
      mix(sample(0, 1, 0), sample(1, 1, 0), fade.x), fade.y);
    const far = mix(mix(sample(0, 0, 1), sample(1, 0, 1), fade.x),
      mix(sample(0, 1, 1), sample(1, 1, 1), fade.x), fade.y);
    const variance = fade.mul(fade).add(vec3(1).sub(fade).pow(2));
    const value = mix(near, far, fade.z).div(variance.x.mul(variance.y).mul(variance.z).sqrt());
    textureStore(target, c, vec4(value, 0, 0, 1)).toWriteOnly();
  })().compute(resolution ** 3);
  return cache;
}

window.noiseBenchmark = { THREE, gpu, tsl, renderer, materialX, generateGPUParticleNoise,
  GPUNoiseCache, permutation, pcg, generateParticleNoise, simplex3, simplex4, legacyCache,
  phase2Reference, phase2Methods, noiseAPI };
window.ready = true;


function phase2Methods(dimension) {
  const { Fn, Loop, float, max, uint, vec4 } = tsl;
  const lowbias = Fn(([point]) => {
    let h = uint(point.x).mul(73856093).bitXor(uint(point.y).mul(19349663))
      .bitXor(uint(point.z).mul(83492791)).bitXor(uint(point.w).mul(2654435761)).toVar();
    h.assign(h.bitXor(h.shiftRight(16)).mul(0x7feb352d));
    h.assign(h.bitXor(h.shiftRight(15)).mul(0x846ca68b));
    return h.bitXor(h.shiftRight(16));
  }).setLayout({ name: 'benchmarkLowbias', type: 'uint', inputs: [{ name: 'point', type: 'ivec4' }] });
  const cheap = createSimplexGPU(lowbias, 'phase2Lowbias');
  const scalar = dimension === 3 ? point => pcg.noise3(point.xyz) : point => pcg.noise4(point);
  const cheapScalar = dimension === 3 ? point => cheap.noise3(point.xyz) : point => cheap.noise4(point);
  const fractal = (point, sample, count = 4) => {
    let result = float(0), weight = 1, total = 0;
    for (let octave = 0; octave < count; octave++) {
      result = result.add(sample(vec4(point.xyz.mul(2 ** octave), point.w)).mul(weight));
      total += weight; weight *= 0.5;
    }
    return result.div(total);
  };
  const fourOctaves = (point, sample) => vec4(fractal(point, sample), 0, 0, 0);
  const independentFractal = (point, count) => vec4(fractal(point, scalar, count),
    fractal(point.add(vec4(31.416, 0, 0, 0)), scalar, count),
    fractal(point.add(vec4(0, 31.416, 0, 0)), scalar, count), 0);

  const differential = (point, mode) => simplexDifferentialGPU(point.xyz, dimension === 3 ? null : point.w, mode);
  const vectorDot = Fn(([position]) => {
    let sum = float(0);
    simplexLatticeGPU(position, dimension, (cell, point) => {
      const g = simplexGradientGPU(dimension, latticeHashGPU(cell)).toVar();
      const m = max(float(0.5).sub(point.dot(point)), 0).toVar(), m2 = m.mul(m).toVar();
      sum = sum.add(g.dot(point).mul(m2.mul(m2)));
    });
    return sum.mul(dimension === 3 ? 74 : 72);
  }).setLayout({ name: `benchmarkVectorDot${dimension}`, type: 'float', inputs: [{ name: 'point', type: 'vec4' }] });
  return {
    sharedScalar: point => vec4(scalar(point), 0, 0, 0),
    lowbias: point => vec4(cheapScalar(point), 0, 0, 0),
    scalarUnrolled4: point => fourOctaves(point, scalar),
    lowbiasUnrolled4: point => fourOctaves(point, cheapScalar),
    gradientDot4: point => fourOctaves(point, vectorDot),
    gradientDot: point => vec4(vectorDot(point), 0, 0, 0),
    independent2: point => independentFractal(point, 2),
    independent4: point => independentFractal(point, 4),
    vector2: point => differential(point, SimplexOutput.Vector)
      .add(differential(vec4(point.xyz.mul(2), point.w), SimplexOutput.Vector).mul(0.5)).div(1.5),
    vector: point => differential(point, SimplexOutput.Vector),
    vectorUnrolled4: point => {
      let value = vec4(0);
      for (let octave = 0; octave < 4; octave++) value = value.add(
        differential(vec4(point.xyz.mul(2 ** octave), point.w), SimplexOutput.Vector).mul(0.5 ** octave));
      return value.div(1.875);
    },
    vectorLoop4: point => {
      const position = point.xyz.toVar(), weight = float(1).toVar(), value = vec4(0).toVar();
      Loop(4, () => {
        value.addAssign(differential(vec4(position, point.w), SimplexOutput.Vector).mul(weight));
        position.mulAssign(2); weight.mulAssign(0.5);
      });
      return value.div(1.875);
    },
    derivative: point => differential(point, SimplexOutput.Derivative),
    curl: point => differential(point, SimplexOutput.Curl),
    bitangentIndependent: point => vec4(differential(point, SimplexOutput.Derivative).xyz.cross(
      differential(point.add(vec4(31.416, 0, 0, 0)), SimplexOutput.Derivative).xyz), 0),
    bitangent: point => differential(point, SimplexOutput.Bitangent),
  };
}
