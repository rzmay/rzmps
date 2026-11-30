import type { Vector3Input } from '../values/valueInput.types';
import * as THREE from 'three';
import type { ModuleOptions } from '../core/Module';
import Particle from '../core/Particle';
import type { DynamicValue } from '../values/dynamicValue.types';
import evaluateDynamicNumber from '../values/evaluateDynamicNumber';
import evaluateDynamicVector from '../values/evaluateDynamicVector';
import { generateGPUParticleNoiseVector, generateParticleNoiseVector } from '../utils/noise.utils';
import NoiseModule, { NoiseOptions } from './NoiseModule';
import { float } from 'three/tsl';
import { TransformMode } from '../enums/TransformMode';

export interface TransformByNoiseOptions extends Partial<ModuleOptions>, NoiseOptions {
    /** Property affected by noise. Defaults to Velocity; enum keys and values are accepted. */
    transformMode: TransformMode | `${TransformMode}`;
    /** Per-axis amplitude sampled by normalized age: position offset, velocity change/second, or force. */
    strength: DynamicValue<Vector3Input>;
    /** Noise time advancement per second of simulation time; zero keeps the noise time slice fixed. */
    scrollSpeed: DynamicValue<number>;
    /** Attenuates noise strength when frequency exceeds one. */
    damping: boolean;
}

/**
 * Applies three decorrelated noise channels to position, velocity or force. Velocity is the default.
 */
class TransformByNoise extends NoiseModule {
    /** Particle property modified by the sampled noise. Defaults to Velocity. */
    transformMode: TransformByNoiseOptions['transformMode'];

    private readonly _noiseVector = new THREE.Vector3();

    /** Creates the modifier with its built-in priority and optional filtering/LOD settings. */
    constructor(public options: Partial<TransformByNoiseOptions> = {}) {
      super(() => {}, { ...options, modifyGPU: undefined });

      // Vector sampling owns the per-particle hooks; no unused parent scalar fields are evaluated.
      this._modify = (particle: Particle, deltaTime: number, context) => {
        const scrollSpeed = evaluateDynamicNumber(this.options.scrollSpeed ?? 0, particle.time, particle.id);
        const time = this.time + (context.system.getEmitterContext().elapsedTime ?? 0) * scrollSpeed;

        const strength = evaluateDynamicVector(this.options.strength, particle.time, particle.id);
        if (this.options.damping) strength.multiplyScalar(1 / Math.max(this.options.frequency ?? 1, 1));

        const force = generateParticleNoiseVector(particle.position, this, time, this._noiseVector)
          .multiplyScalar(2).addScalar(-1).multiply(strength);

        switch (this.transformMode) {
          case TransformMode.Position:
            particle.position.add(force);
            break;
          case TransformMode.Force: {
            const mass = Number.isFinite(particle.mass) && particle.mass > 0 ? particle.mass : 1;
            particle.acceleration.addScaledVector(force, 1 / mass);
            break;
          }
          default:
            particle.velocity.addScaledVector(force, deltaTime);
        }
      };
      this.modifyGPU = (particle, deltaTime, context) => {
        let strength = this.evaluateDynamicGPU.vector(
          'strength',
          () => this.options.strength,
          particle.time,
          new THREE.Vector3(),
          particle.index,
        );
        if (this.options.damping) {
          strength = strength.div(Math.max(this.options.frequency ?? 1, 1));
        }
        const scrollSpeed = this.evaluateDynamicGPU.number(
          'scrollSpeed',
          () => this.options.scrollSpeed,
          particle.time,
          0,
          particle.index,
        );
        const time = context.elapsedTimeNode.mul(scrollSpeed).add(this.time);
        const force = generateGPUParticleNoiseVector(particle.position, this, time).mul(2).sub(1).mul(strength);

        switch (this.transformMode) {
          case TransformMode.Position:
            particle.position.addAssign(force);
            break;
          case TransformMode.Force: {
            const mass = particle.mass.greaterThan(0).and(particle.mass.lessThanEqual(3.402823466e38))
              .select(particle.mass, float(1));
            particle.acceleration.addAssign(force.div(mass));
            break;
          }
          default:
            particle.velocity.addAssign(force.mul(deltaTime));
        }
      };
      this.transformMode = options.transformMode ?? TransformMode.Velocity;
    }

}

export default TransformByNoise;
