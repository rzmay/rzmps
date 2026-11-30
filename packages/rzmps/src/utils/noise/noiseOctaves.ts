import type { NoiseSettings } from '../noise.utils';

interface OctavePlan {
  octaves: number;
  frequency: number;
  lacunarity: number;
  persistence: number;
  frequencies: Float64Array;
  amplitudes: Float64Array;
  normalization: number;
}

const plans = new WeakMap<NoiseSettings, OctavePlan>();

/** Reuse constant octave coefficients; mutable module settings invalidate only their own plan. */
export default function noiseOctaves(settings: NoiseSettings): OctavePlan {
  const previous = plans.get(settings);
  if (previous && previous.octaves === settings.octaves && previous.frequency === settings.frequency
    && previous.lacunarity === settings.lacunarity && previous.persistence === settings.persistence) return previous;

  const count = Math.max(0, Math.trunc(settings.octaves));
  const frequencies = new Float64Array(count), amplitudes = new Float64Array(count);
  let frequency = settings.frequency, amplitude = 1, total = 0;
  for (let i = 0; i < count; i++) {
    frequencies[i] = frequency;
    amplitudes[i] = amplitude;
    total += amplitude;
    frequency *= settings.lacunarity;
    amplitude *= settings.persistence;
  }

  const plan = { octaves: settings.octaves, frequency: settings.frequency, lacunarity: settings.lacunarity,
    persistence: settings.persistence, frequencies, amplitudes, normalization: 1 / (total || 1) };
  plans.set(settings, plan);
  return plan;
}
