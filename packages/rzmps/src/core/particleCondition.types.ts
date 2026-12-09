import type Particle from './Particle';
import type { GPUParticleLike } from '../simulation/gpu/Particle';
import type { Node } from 'three/webgpu';
import type { EventExecutionContext } from '../events/EventReceiver';
import type ParticleSystem from './ParticleSystem';

/** Shared particle predicate, used before a component performs per-particle work. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ParticleCondition<Context = EventExecutionContext, Data = any> = (
  particle: Particle<Data>,
  deltaTime: number,
  context: Context,
) => boolean;

/** Shader equivalent; the owning component supplies its execution context. */
export type ParticleGPUCondition<Context = { system: ParticleSystem }> = (
  particle: GPUParticleLike,
  deltaTime: Node<'float'>,
  context: Context,
) => Node<'bool'>;
