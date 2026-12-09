import { nanoid } from 'nanoid';
import seedrandom from 'seedrandom';

/** Uniform random number generator returning values in [0, 1). */
export type RandomSource = () => number;

// Library sampling draws from the innermost active system scope. Scopes are entered only for synchronous
// simulation work, so independent systems never share a stream and Math.random itself is never replaced.
const scopes: RandomSource[] = [];

/** Runs `work` with `source` as the library's random stream; without a source the current stream is kept. */
export function withRandomSource<T>(source: RandomSource | undefined, work: () => T): T {
  if (!source) return work();
  scopes.push(source);
  try {
    return work();
  } finally {
    scopes.pop();
  }
}

/** Whether a seeded system stream is active. */
export function hasRandomSource(): boolean {
  return scopes.length > 0;
}

/** Next value from the active system stream, or Math.random when no seeded system is running. */
export function random(): number {
  const source = scopes[scopes.length - 1];
  return source ? source() : Math.random();
}

/** Deterministic stream for a seed; reuses seedrandom's Tyche-i generator, as elsewhere in the library. */
export function createRandomSource(seed: number | string): RandomSource {
  const generator = seedrandom.tychei(String(seed));
  return () => generator.quick();
}

/** Nonzero unsigned 32-bit value derived from a seed; GPU hashes treat zero as unseeded. */
export function seedToUint(seed: number | string): number {
  return (seedrandom.tychei(`gpu:${String(seed)}`).int32() >>> 0) || 1;
}

const ID_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

/** Particle identity: nanoid normally, or the same format drawn from the active seeded stream. */
export function randomId(): string {
  if (!hasRandomSource()) return nanoid();
  let id = '';
  for (let index = 0; index < 21; index += 1) id += ID_ALPHABET[Math.floor(random() * 64)];
  return id;
}
