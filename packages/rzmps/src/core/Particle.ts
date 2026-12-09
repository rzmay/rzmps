import { random, randomId } from '../values/random.utils';
import { copyParticleGPUIdentity } from './particleIdentity.utils';
import * as THREE from 'three';
import { transformParticleFrame } from '../simulation/simulationFrame.utils';
import type { Tag } from '../types/tag.types';
import type ParticleSystem from './ParticleSystem';
import type { SubSystemSource } from '../emission/EmissionSource';
import type { SimulationEvent } from '../events/EventReceiver';
import type { GPUParticleLike, GPUParticleUpdateContext } from '../simulation/gpu/Particle';
import type { GPUEventNodeRecord } from '../events/gpu/EventBuffer';
import type { Node } from 'three/webgpu';

export interface ParticleOptions {
  position: THREE.Vector3;
  orbitCenter: THREE.Vector3;
  rotation: THREE.Vector3;
  scale: THREE.Vector3;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  scalarVelocity: THREE.Vector3;
  acceleration: THREE.Vector3;
  angularAcceleration: THREE.Vector3;
  scalarAcceleration: THREE.Vector3;
  speed: number;
  color: THREE.Color;
  tags: Tag[];
  alpha: number;
  lifetime: number;
  mass: number;
  distortionStrength: number;
}

export type ParticleStartValues = Required<Omit<ParticleOptions, 'tags'>> & { tags?: Tag[] };
export type ParticleCachedValues = Omit<ParticleStartValues, 'tags'>;

export interface ParticleNoiseValues {
  noise: number;
  noise4d: number;
}

/** Creation-time inputs, available synchronously before simulation and spawn observers. */
export interface ParticleInitializationContext {
  readonly system: ParticleSystem;
  readonly source?: SubSystemSource;
  readonly event?: SimulationEvent;
  /** Snapshot of the event producer's simulation-to-world frame. */
  readonly sourceToWorld?: THREE.Matrix4;
  /** Frame interpreting the newborn particle attributes at this initialization boundary. */
  readonly birthToWorld?: THREE.Matrix4;
  /** Application record this particle was emitted for by {@link ParticleSystem.emitRecords}. */
  readonly record?: unknown;
  /** Position of {@link record} in the array passed to {@link ParticleSystem.emitRecords}. */
  readonly recordIndex?: number;
}

/** Native GPU creation-time inputs; event snapshots stay in the existing run buffer. */
export interface GPUParticleInitializationContext extends GPUParticleUpdateContext {
  readonly source?: GPUParticleLike;
  readonly event?: GPUEventNodeRecord;
  readonly sourceToWorld?: Node<'mat4'>;
  readonly birthToWorld?: Node<'mat4'>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ParticleInitializer<Data = any> = (
  particle: Particle<Data>,
  context: ParticleInitializationContext,
) => void;
export type GPUParticleInitializer = (particle: GPUParticleLike, context: GPUParticleInitializationContext) => void;

/**
 * @internal Source-space ownership survives event snapshots and emission-run lifetimes.
 * CPU simulation applies transform deltas from this history; GPU history lives in gpu/SourceFrameBuffer.ts.
 */
export interface ParticleSourceBinding {
  source: SubSystemSource;
  previous: THREE.Matrix4;
  slot: number;
  generation: number;
}

// Weak ownership keeps runtime attachment data out of particle serialization and clones.
const sourceBindings = new WeakMap<Particle, ParticleSourceBinding>();

/** @internal Reads attachment state without adding serializable fields to the particle. */
export function getParticleSourceBinding(particle: Particle): ParticleSourceBinding | undefined {
  return sourceBindings.get(particle);
}

/** @internal Sets or releases the source transform history used by CPU simulation. */
export function setParticleSourceBinding(particle: Particle, binding?: ParticleSourceBinding): void {
  if (binding) sourceBindings.set(particle, binding);
  else sourceBindings.delete(particle);
}

type ParticleEventOwner = { emitEvent(id: string, event: string, data?: unknown): void };
// Ownership stays outside serializable/cloned particle attributes: JSON, structured clone and
// Particle.clone() skip symbol keys. A symbol property is much cheaper than a WeakMap entry for
// the short-lived particles that every GPU readback creates.
const eventOwner = /* @__PURE__ */ Symbol('rzmps.particleEventOwner');
/**
 * Mutable particle state with separate birth and cached permanent values. `Data` types {@link data}; it is a
 * TypeScript-only parameter and defaults to `any`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
class Particle<Data = any> {
  private _materialCopy?: THREE.Vector4;
  private _materialCopyU?: THREE.Vector4;
  private _materialCopyV?: THREE.Vector4;

  /** Material source ID, impact UV, and sampling mode. Allocated on first access. */
  get materialCopy(): THREE.Vector4 { return this._materialCopy ??= new THREE.Vector4(); }
  set materialCopy(value: THREE.Vector4) { this._materialCopy = value; }

  /** UV gradient rows, transformed into particle-local coordinates at birth. Allocated on first access. */
  get materialCopyU(): THREE.Vector4 { return this._materialCopyU ??= new THREE.Vector4(); }
  set materialCopyU(value: THREE.Vector4) { this._materialCopyU = value; }
  get materialCopyV(): THREE.Vector4 { return this._materialCopyV ??= new THREE.Vector4(); }
  set materialCopyV(value: THREE.Vector4) { this._materialCopyV = value; }

  /** @internal Uploads appearance without allocating unused CPU vectors. */
  writeMaterialCopy(target: Float32Array, offset: number): void {
    // Match Vector4 defaults for untouched CPU particles, including its fourth component.
    target.fill(0, offset, offset + 12);
    target[offset + 3] = target[offset + 7] = target[offset + 11] = 1;
    this._materialCopy?.toArray(target, offset);
    this._materialCopyU?.toArray(target, offset + 4);
    this._materialCopyV?.toArray(target, offset + 8);
  }

  position: THREE.Vector3;

  orbitCenter: THREE.Vector3;

  rotation: THREE.Vector3;

  scale: THREE.Vector3;

  velocity: THREE.Vector3;

  angularVelocity: THREE.Vector3;

  scalarVelocity: THREE.Vector3;

  acceleration: THREE.Vector3;

  angularAcceleration: THREE.Vector3;

  scalarAcceleration: THREE.Vector3;

  speed: number;

  color: THREE.Color;

  alpha: number;

  /** Extensive visual energy; simulation particles contribute one by default. */
  contribution = 1;

  mass: number = 1;

  distortionStrength: number = 1;

  alive: boolean = true;

  startTime: number;

  lifetime: number;

  time: number;

  private _realtime = 0;
  // Negative internal age carries a newborn's within-step birth offset. Observers see age zero.
  get realtime(): number { return Math.max(0, this._realtime); }
  set realtime(value: number) { this._realtime = value; }

  /** @internal Packed age used when uploading staged CPU births. */
  get simulationAge(): number { return this._realtime; }
  /** @internal Seconds available to this particle in the current simulation step. */
  getSimulationDeltaTime(deltaTime: number, integrated = false): number {
    return integrated ? Math.min(deltaTime, this.realtime / 1000)
      : Math.max(0, deltaTime + Math.min(0, this._realtime / 1000));
  }
  /** @internal Consumes a pending birth offset while advancing public age. */
  advanceAge(deltaTime: number): void { this._realtime += deltaTime * 1000; }

  id: string;

  /** Persistent birth priority, independent of identity. */
  lodPriority = random();
  /** Immediate visual parent; null for simulated particles. */
  parent: Particle | null = null;
  get isChild(): boolean {
    return this.parent !== null;
  }
  get root(): Particle {
    return this.parent?.root ?? this;
  }

  private _start: ParticleStartValues;

  get start(): Readonly<ParticleStartValues> {
    return this._start;
  }

  private _cachedValues?: ParticleCachedValues;

  noise: Record<string, ParticleNoiseValues>;

  tags?: Tag[];

  /** Emission origin retained independently of simulation space. */
  get source(): SubSystemSource | undefined {
    const source = getParticleSourceBinding(this)?.source;
    return source?.alive ? source : undefined;
  }

  /** Current particle age in seconds. */
  get age(): number { return this.realtime / 1000; }

  /**
   * Application data, CPU only: GPU simulation never reads it, and readback mirrors do not carry it. A newborn
   * starts with `{}`; assign fields in an initializer. Particles are not reused, so data never leaks between
   * births, and clearing or resetting the system discards it with the particles.
   */
  data: Data;

  constructor(options: Partial<ParticleOptions> = {}) {
    this.position = options.position?.clone() ?? new THREE.Vector3();
    this.orbitCenter = options.orbitCenter?.clone() ?? this.position.clone();
    this.rotation = options.rotation?.clone() ?? new THREE.Vector3();
    this.scale = options.scale?.clone() ?? new THREE.Vector3(1, 1, 1);
    this.velocity = options.velocity?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.angularVelocity = options.angularVelocity?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.scalarVelocity = options.scalarVelocity?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.acceleration = options.acceleration?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.angularAcceleration = options.angularAcceleration?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.scalarAcceleration = options.scalarAcceleration?.clone() ?? new THREE.Vector3(0, 0, 0);
    this.speed = options.speed ?? 1;
    this.color = options.color?.clone() ?? new THREE.Color(0xffffff);
    this.alpha = options.alpha ?? 1;
    this.mass = options.mass ?? 0;
    this.distortionStrength = options.distortionStrength ?? 1;

    this.lifetime = options.lifetime ?? 5;
    this.startTime = Date.now();
    this.time = 0;
    this.realtime = 0;

    this.id = randomId();
    this.tags = options.tags ? [...options.tags] : undefined;

    this._start = this.createValues();
    this.noise = {};
    this.data = {} as Data;
  }

  /** Dispatches a named event through this simulated particle's owner. */
  emitEvent(event: string, data?: unknown): this {
    (this as { [eventOwner]?: ParticleEventOwner })[eventOwner]?.emitEvent(this.id, event, data);
    return this;
  }

  /** @internal */
  setEventOwner(owner: ParticleEventOwner): void {
    (this as { [eventOwner]?: ParticleEventOwner })[eventOwner] = owner;
  }

  cache() {
    this._cachedValues = this.writeValues(this._cachedValues);
  }

  cacheValues(values: ParticleCachedValues) {
    // Every cached field is assigned below; writing current values first is only needed to allocate.
    this._cachedValues ??= this.writeValues();
    this._cachedValues.lifetime = values.lifetime;
    this._cachedValues.position.copy(values.position);
    this._cachedValues.orbitCenter.copy(values.orbitCenter);
    this._cachedValues.rotation.copy(values.rotation);
    this._cachedValues.scale.copy(values.scale);
    this._cachedValues.velocity.copy(values.velocity);
    this._cachedValues.angularVelocity.copy(values.angularVelocity);
    this._cachedValues.scalarVelocity.copy(values.scalarVelocity);
    this._cachedValues.acceleration.copy(values.acceleration);
    this._cachedValues.angularAcceleration.copy(values.angularAcceleration);
    this._cachedValues.scalarAcceleration.copy(values.scalarAcceleration);
    this._cachedValues.speed = values.speed;
    this._cachedValues.mass = values.mass;
    this._cachedValues.distortionStrength = values.distortionStrength;
    this._cachedValues.color.copy(values.color);
    this._cachedValues.alpha = values.alpha;
  }

  restore() {
    if (!this._cachedValues) return;

    this.applyValues(this._cachedValues);
  }

  snapshot(): ParticleCachedValues {
    return this.writeValues();
  }

  /** @internal Writes a snapshot into reusable storage for per-step simulation bookkeeping. */
  snapshotInto(target?: ParticleCachedValues): ParticleCachedValues {
    return this.writeValues(target);
  }

  /** @internal Changes the reference frame without losing birth or cached permanent values. */
  transformSimulationFrame(matrix: THREE.Matrix4): void {
    transformParticleFrame(this, matrix);
    transformParticleFrame(this._start, matrix);
    if (this._cachedValues) transformParticleFrame(this._cachedValues, matrix);
  }

  kill(): void {
    this.realtime = Number.POSITIVE_INFINITY;
    this.time = Number.POSITIVE_INFINITY;
    this.alive = false;
  }

  /** Copies current state with independent vectors, color, tags, and birth snapshot. */
  clone(): Particle<Data> {
    // A snapshot keeps its identity; constructing a newborn would generate and discard a new ID.
    const particle: Particle<Data> = Object.create(Particle.prototype);
    this.copySnapshotTo(particle);
    return particle;
  }

  /** @internal Refresh an unobserved snapshot, reusing its independent attribute storage. */
  copySnapshotTo(particle: Particle): void {
    if (particle.position) this.writeValues(particle);
    else Object.assign(particle, this.writeValues());
    particle.tags = this.tags ? [...this.tags] : undefined;
    particle._start = particle.writeValues(particle._start);
    particle._start.tags = particle.tags ? [...particle.tags] : undefined;
    particle._cachedValues = undefined;

    particle.startTime = this.startTime;
    particle.time = this.time;
    particle.realtime = this.realtime;
    particle.alive = this.alive;
    particle.id = this.id;
    copyParticleGPUIdentity(this, particle);
    particle.lodPriority = this.lodPriority;
    particle._materialCopy = this._materialCopy ? particle.materialCopy.copy(this._materialCopy) : undefined;
    particle._materialCopyU = this._materialCopyU ? particle.materialCopyU.copy(this._materialCopyU) : undefined;
    particle._materialCopyV = this._materialCopyV ? particle.materialCopyV.copy(this._materialCopyV) : undefined;
    const binding = getParticleSourceBinding(this);
    setParticleSourceBinding(particle, binding ? { ...binding, previous: binding.previous.clone() } : undefined);
    particle.parent = this.parent;
    particle.contribution = this.contribution;
    particle.noise = { ...this.noise };
    particle.data = { ...(this.data as object) } as Data;
  }

  /**
   * Creates a render-only view without running the constructor or cloning attributes.
   * Unspecified references, including simulation snapshots, remain shared and must be treated as read-only.
   * Override objects are used directly; clone() still provides independent particle attributes.
   */
  shallowClone(id: string, overrides: Partial<ParticleOptions> = {}): Particle {
    const particle = Object.assign(Object.create(Object.getPrototypeOf(this)), this, overrides, { id });
    const binding = getParticleSourceBinding(this);
    if (binding) setParticleSourceBinding(particle, { ...binding, previous: binding.previous.clone() });
    return particle;
  }

  lerp(target: Particle | ParticleCachedValues, alpha: number): this {
    const ratio = Math.min(Math.max(alpha, 0), 1);

    this.lifetime += (target.lifetime - this.lifetime) * ratio;
    this.position.lerp(target.position, ratio);
    this.orbitCenter.lerp(target.orbitCenter, ratio);
    this.rotation.lerp(target.rotation, ratio);
    this.scale.lerp(target.scale, ratio);
    this.velocity.lerp(target.velocity, ratio);
    this.angularVelocity.lerp(target.angularVelocity, ratio);
    this.scalarVelocity.lerp(target.scalarVelocity, ratio);
    this.acceleration.lerp(target.acceleration, ratio);
    this.angularAcceleration.lerp(target.angularAcceleration, ratio);
    this.scalarAcceleration.lerp(target.scalarAcceleration, ratio);
    this.speed += (target.speed - this.speed) * ratio;
    this.mass += (target.mass - this.mass) * ratio;
    this.distortionStrength += (target.distortionStrength - this.distortionStrength) * ratio;
    this.color.lerp(target.color, ratio);
    this.alpha += (target.alpha - this.alpha) * ratio;

    return this;
  }

  localToWorld(matrixWorld: THREE.Matrix4, normalMatrix: THREE.Matrix3): void {
    this.position.applyMatrix4(matrixWorld);
    this.orbitCenter.applyMatrix4(matrixWorld);
    this.velocity.applyMatrix3(normalMatrix);
    this.scalarVelocity.applyMatrix3(normalMatrix);
    this.acceleration.applyMatrix3(normalMatrix);
    this.scalarAcceleration.applyMatrix3(normalMatrix);

    this._start.position.applyMatrix4(matrixWorld);
    this._start.orbitCenter.applyMatrix4(matrixWorld);
    this._start.velocity.applyMatrix3(normalMatrix);
    this._start.scalarVelocity.applyMatrix3(normalMatrix);
    this._start.acceleration.applyMatrix3(normalMatrix);
    this._start.scalarAcceleration.applyMatrix3(normalMatrix);

    this._cachedValues = undefined;
  }

  worldToLocal(inverseWorldMatrix: THREE.Matrix4, inverseNormalMatrix: THREE.Matrix3): void {
    this.position.applyMatrix4(inverseWorldMatrix);
    this.orbitCenter.applyMatrix4(inverseWorldMatrix);
    this.velocity.applyMatrix3(inverseNormalMatrix);
    this.scalarVelocity.applyMatrix3(inverseNormalMatrix);
    this.acceleration.applyMatrix3(inverseNormalMatrix);
    this.scalarAcceleration.applyMatrix3(inverseNormalMatrix);

    this._start.position.applyMatrix4(inverseWorldMatrix);
    this._start.orbitCenter.applyMatrix4(inverseWorldMatrix);
    this._start.velocity.applyMatrix3(inverseNormalMatrix);
    this._start.scalarVelocity.applyMatrix3(inverseNormalMatrix);
    this._start.acceleration.applyMatrix3(inverseNormalMatrix);
    this._start.scalarAcceleration.applyMatrix3(inverseNormalMatrix);

    this._cachedValues = undefined;
  }

  private createValues(): ParticleStartValues {
    const values = this.writeValues<ParticleStartValues>();
    values.tags = this.tags ? [...this.tags] : undefined;
    return values;
  }

  private writeValues<T extends ParticleCachedValues>(target?: T): T {
    const values = target ?? {
      position: new THREE.Vector3(),
      orbitCenter: new THREE.Vector3(),
      rotation: new THREE.Vector3(),
      scale: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
      scalarVelocity: new THREE.Vector3(),
      acceleration: new THREE.Vector3(),
      angularAcceleration: new THREE.Vector3(),
      scalarAcceleration: new THREE.Vector3(),
      color: new THREE.Color(),
      lifetime: 0,
      speed: 1,
      alpha: 1,
      mass: 0,
      distortionStrength: 1,
    } as T;

    values.lifetime = this.lifetime;
    values.position.copy(this.position);
    values.orbitCenter.copy(this.orbitCenter);
    values.rotation.copy(this.rotation);
    values.scale.copy(this.scale);
    values.velocity.copy(this.velocity);
    values.angularVelocity.copy(this.angularVelocity);
    values.scalarVelocity.copy(this.scalarVelocity);
    values.acceleration.copy(this.acceleration);
    values.angularAcceleration.copy(this.angularAcceleration);
    values.scalarAcceleration.copy(this.scalarAcceleration);
    values.speed = this.speed;
    values.mass = this.mass;
    values.distortionStrength = this.distortionStrength;
    values.color.copy(this.color);
    values.alpha = this.alpha;

    return values;
  }

  private applyValues(values: ParticleCachedValues): void {
    this.lifetime = values.lifetime;
    this.position.copy(values.position);
    this.orbitCenter.copy(values.orbitCenter);
    this.rotation.copy(values.rotation);
    this.scale.copy(values.scale);
    this.velocity.copy(values.velocity);
    this.angularVelocity.copy(values.angularVelocity);
    this.scalarVelocity.copy(values.scalarVelocity);
    this.acceleration.copy(values.acceleration);
    this.angularAcceleration.copy(values.angularAcceleration);
    this.scalarAcceleration.copy(values.scalarAcceleration);
    this.speed = values.speed;
    this.mass = values.mass;
    this.distortionStrength = values.distortionStrength;
    this.color.copy(values.color);
    this.alpha = values.alpha;
  }
}

export default Particle;
