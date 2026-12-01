import type Particle from './Particle';

const gpuIdentities = new WeakMap<Particle, { id: string; words: readonly [number, number] }>();

/** Preserve a GPU slot/generation identity on CPU snapshots without replacing their public string IDs. */
export function setParticleGPUIdentity(particle: Particle, slot: number, generation: number): void {
  const previous = gpuIdentities.get(particle);
  if (previous?.id === particle.id && previous.words[0] === (slot >>> 0)
    && previous.words[1] === (generation >>> 0)) return;
  gpuIdentities.set(particle, { id: particle.id, words: [slot >>> 0, generation >>> 0] });
}

/** Native readbacks encode their identity in the ID; CPU-only particles use a stable string hash. */
export function getParticleIdentity(particle: Particle): readonly [number, number] {
  const known = gpuIdentities.get(particle);
  if (known?.id === particle.id) return known.words;

  const native = /^gpu:(\d+):(\d+)$/.exec(particle.id);
  if (native) {
    setParticleGPUIdentity(particle, Number(native[1]), Number(native[2]));
    return gpuIdentities.get(particle)!.words;
  }

  let hash = 0;
  for (let index = 0; index < particle.id.length; index++) {
    hash = (Math.imul(hash, 31) + particle.id.charCodeAt(index)) >>> 0;
  }
  setParticleGPUIdentity(particle, hash, 0);
  return gpuIdentities.get(particle)!.words;
}

/** Clone GPU identity only when the public identity remains the same. */
export function copyParticleGPUIdentity(source: Particle, target: Particle): void {
  const identity = gpuIdentities.get(source);
  if (identity?.id === source.id && source.id === target.id) gpuIdentities.set(target, identity);
}
