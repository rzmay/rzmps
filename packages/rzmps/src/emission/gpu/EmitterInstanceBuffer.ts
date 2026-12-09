import * as THREE from 'three';
import type { GPUAllocationWriter } from '../../simulation/gpu/AllocationBuffer';
import { StorageBufferAttribute } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { atomicAdd, atomicLoad, atomicStore, Loop, storage, uint, float } from 'three/tsl';
import {
  destroyStorageAttribute,
  enumValueCount,
  initializeStorageAttribute,
  readPackedVec4,
  writePackedVec4,
  type AtomicUintStorage,
  type GPUReadbackRenderer,
  type GPUStorageBufferRenderer,
  type PackedFloatStorage,
  type PackedUintStorage,
} from '../../utils/gpu/storage.utils';

enum EmitterFloatSlot {
  Timing,
  LastDistancePositionDuration,
}

enum EmitterUintSlot {
  Identity,
  State,
}

enum EmitterRuntimeCounter {
  RequestedParticles,
  ClaimedRequests,
  ClaimedReplacements,
  PendingRequests,
}

const FLOAT_SLOT_COUNT = /* @__PURE__ */ enumValueCount(EmitterFloatSlot);
const BASE_UINT_SLOT_COUNT = /* @__PURE__ */ enumValueCount(EmitterUintSlot);
const RUNTIME_COUNTER_COUNT = /* @__PURE__ */ enumValueCount(EmitterRuntimeCounter);

export interface GPUEmitterInstanceRecord {
  active: boolean;
  parentSlot: number;
  parentGeneration: number;
  emitterIndex: number;
  runId: number;
  flags: number;
  firedBurstsMask: number;
  firedBurstWords?: readonly number[];
  startTime: number;
  lastSpawn: number;
  distanceCredit: number;
  elapsedTime: number;
  lastDistancePosition: THREE.Vector3;
  duration: number;
}

/** Indexed execution state: standalone entry, live source slot, or event snapshot slot.
 * Bindings differ, but timing, request submission and retirement use the same runtime.
 */
export class GPUEmitterInstanceRuntime {
  readonly timing: Node<'vec4'>;
  readonly distance: Node<'vec4'>;
  readonly identity: Node<'uvec4'>;
  readonly burstState: Node<'uvec4'>;

  private readonly index: Node<'uint'> | number;
  private readonly state: GPUEmitterInstanceBufferState;
  private readonly uintOffset: Node<'uint'> | number;
  private readonly counters: AtomicUintStorage;
  private readonly counterOffset: Node<'uint'> | number;

  constructor(state: GPUEmitterInstanceBufferState, index: Node<'uint'> | number) {
    this.state = state;
    this.index = index;
    const floatStorage = state.floatStorage;
    const uintStorage = state.uintStorage;

    const floatIndex = typeof index === 'number' ? index * state.floatSlotCount : index.mul(state.floatSlotCount);
    const uintIndex = typeof index === 'number' ? index * state.uintSlotCount : index.mul(state.uintSlotCount);
    this.uintOffset = uintIndex;
    this.timing = floatStorage.element(
      typeof floatIndex === 'number' ? floatIndex + EmitterFloatSlot.Timing : floatIndex.add(EmitterFloatSlot.Timing),
    );
    this.distance = floatStorage.element(
      typeof floatIndex === 'number'
        ? floatIndex + EmitterFloatSlot.LastDistancePositionDuration
        : floatIndex.add(EmitterFloatSlot.LastDistancePositionDuration),
    );
    this.identity = uintStorage.element(
      typeof uintIndex === 'number' ? uintIndex + EmitterUintSlot.Identity : uintIndex.add(EmitterUintSlot.Identity),
    );
    this.burstState = uintStorage.element(
      typeof uintIndex === 'number' ? uintIndex + EmitterUintSlot.State : uintIndex.add(EmitterUintSlot.State),
    );
    this.counters = state.runtimeCounterStorage;
    this.counterOffset = typeof index === 'number' ? index * RUNTIME_COUNTER_COUNT : index.mul(RUNTIME_COUNTER_COUNT);
  }

  /** Per-step request groups live in the existing emitter buffer, never particle storage.
   * [exclusive request end, first birth offset, interval, unused]. */
  birthSchedule(group: number): Node<'vec4'> {
    const slot = FLOAT_SLOT_COUNT + group;
    return this.state.floatStorage.element(
      typeof this.index === 'number'
        ? this.index * this.state.floatSlotCount + slot
        : this.index.mul(this.state.floatSlotCount).add(slot),
    );
  }

  birthOffset(claim: Node<'uint'>, burstCount: number): Node<'float'> {
    const offset = float(0).toVar('birthOffset');
    let previous = float(0) as Node<'float'>;
    for (let group = 0; group < burstCount + 3; group += 1) {
      const schedule = this.birthSchedule(group);
      const request = float(claim);
      // A select expression keeps empty groups harmless without another storage binding.
      offset.assign(
        request
          .greaterThanEqual(previous)
          .and(request.lessThan(schedule.x))
          .select(schedule.y.add(request.sub(previous).mul(schedule.z)), offset),
      );
      previous = schedule.x;
    }
    return offset;
  }

  firedBurstWord(index: number): Node<'uint'> {
    if (index < 0 || index >= this.state.burstWordCount) {
      throw new Error(`GPU emitter burst word ${index} is outside capacity ${this.state.burstWordCount}.`);
    }
    if (index === 0) return this.burstState.z;

    const overflowIndex = index - 1;
    const slot = BASE_UINT_SLOT_COUNT + Math.floor(overflowIndex / 4);
    const packed = this.state.uintStorage.element(
      typeof this.uintOffset === 'number' ? this.uintOffset + slot : this.uintOffset.add(slot),
    );
    return packed[['x', 'y', 'z', 'w'][overflowIndex % 4] as 'x' | 'y' | 'z' | 'w'];
  }

  /** @internal Submit this instance's births to its emitter's shared allocation/birth pass. */
  queueBirths(writer: GPUAllocationWriter, destination: GPUEmitterInstanceRuntime, sourceIndex: Node<'uint'>): void {
    const count = this.requestCount();
    const offset = destination.reserveRequestCount(count);
    this.birthSchedule(0).w.assign(float(offset));
    Loop({ start: 0, end: count, type: 'uint' }, ({ i }) => {
      writer.storeEmissionSource(offset.add(i), sourceIndex);
    });
  }

  /** @internal A reused slot starts a fresh clock and burst state on its next preparation. */
  retire(): void {
    this.identity.x.assign(uint(0));
    this.resetRequestCount(uint(0));
  }

  private counter(index: number): Node<'uint'> {
    return this.counters.element(
      typeof this.counterOffset === 'number' ? this.counterOffset + index : this.counterOffset.add(index),
    );
  }

  // Multiple invocations may update these counters concurrently. Atomic store,
  // add, and load make reset, reservation, and observation race-free on the GPU.
  resetRequestCount(value: Node<'uint'> | number): void {
    atomicStore(
      this.counter(EmitterRuntimeCounter.RequestedParticles),
      typeof value === 'number' ? uint(value) : value,
    );
    atomicStore(this.counter(EmitterRuntimeCounter.ClaimedRequests), uint(0));
    atomicStore(this.counter(EmitterRuntimeCounter.ClaimedReplacements), uint(0));
  }

  addRequestCount(value: Node<'uint'> | number): void {
    atomicAdd(this.counter(EmitterRuntimeCounter.RequestedParticles), typeof value === 'number' ? uint(value) : value);
  }

  reserveRequestCount(value: Node<'uint'> | number): Node<'uint'> {
    return atomicAdd(
      this.counter(EmitterRuntimeCounter.RequestedParticles),
      typeof value === 'number' ? uint(value) : value,
    );
  }

  requestCount(): Node<'uint'> {
    return atomicLoad(this.counter(EmitterRuntimeCounter.RequestedParticles));
  }

  claimRequest(): Node<'uint'> {
    return atomicAdd(this.counter(EmitterRuntimeCounter.ClaimedRequests), uint(1));
  }

  claimCount(): Node<'uint'> {
    return atomicLoad(this.counter(EmitterRuntimeCounter.ClaimedRequests));
  }

  claimReplacement(): Node<'uint'> {
    return atomicAdd(this.counter(EmitterRuntimeCounter.ClaimedReplacements), uint(1));
  }

  replacementCount(): Node<'uint'> {
    return atomicLoad(this.counter(EmitterRuntimeCounter.ClaimedReplacements));
  }

  pendingRequestCount(): Node<'uint'> {
    return atomicLoad(this.counter(EmitterRuntimeCounter.PendingRequests));
  }

  setPendingRequestCount(value: Node<'uint'> | number): void {
    atomicStore(this.counter(EmitterRuntimeCounter.PendingRequests), typeof value === 'number' ? uint(value) : value);
  }
}

export class GPUEmitterInstanceBufferState {
  readonly capacity: number;
  readonly burstWordCount: number;
  readonly uintSlotCount: number;
  readonly floatSlotCount: number;
  readonly floatAttribute: StorageBufferAttribute;
  readonly uintAttribute: StorageBufferAttribute;
  readonly runtimeCounterAttribute: StorageBufferAttribute;
  readonly floatStorage: PackedFloatStorage;
  readonly uintStorage: PackedUintStorage;
  readonly runtimeCounterStorage: AtomicUintStorage;

  private readonly floatData: Float32Array;
  private readonly uintData: Uint32Array;
  private readonly runtimeCounterData: Uint32Array;

  constructor(
    capacity: number,
    readonly maxBurstCount = 0,
  ) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.floatSlotCount = FLOAT_SLOT_COUNT + maxBurstCount + 3;
    this.burstWordCount = Math.max(1, Math.ceil(Math.max(0, maxBurstCount) / 32));
    this.uintSlotCount = BASE_UINT_SLOT_COUNT + Math.ceil((this.burstWordCount - 1) / 4);
    this.floatData = new Float32Array(this.capacity * this.floatSlotCount * 4);
    this.uintData = new Uint32Array(this.capacity * this.uintSlotCount * 4);
    this.runtimeCounterData = new Uint32Array(this.capacity * RUNTIME_COUNTER_COUNT);
    this.floatAttribute = new StorageBufferAttribute(this.floatData, 4);
    this.uintAttribute = new StorageBufferAttribute(this.uintData, 4);
    this.runtimeCounterAttribute = new StorageBufferAttribute(this.runtimeCounterData, 1);
    this.floatStorage = storage(this.floatAttribute, 'vec4', this.capacity * this.floatSlotCount) as PackedFloatStorage;
    this.uintStorage = storage(this.uintAttribute, 'uvec4', this.capacity * this.uintSlotCount) as PackedUintStorage;
    this.runtimeCounterStorage = storage(
      this.runtimeCounterAttribute,
      'uint',
      this.capacity * RUNTIME_COUNTER_COUNT,
    ).toAtomic() as AtomicUintStorage;
  }

  initialize(renderer: GPUStorageBufferRenderer): void {
    initializeStorageAttribute(renderer, this.floatAttribute);
    initializeStorageAttribute(renderer, this.uintAttribute);
    initializeStorageAttribute(renderer, this.runtimeCounterAttribute);
  }

  dispose(renderer: GPUStorageBufferRenderer | undefined): void {
    destroyStorageAttribute(renderer, this.floatAttribute);
    destroyStorageAttribute(renderer, this.uintAttribute);
    destroyStorageAttribute(renderer, this.runtimeCounterAttribute);
  }

  reset(): void {
    this.floatData.fill(0);
    this.uintData.fill(0);
    this.runtimeCounterData.fill(0);
    this.floatAttribute.needsUpdate = true;
    this.uintAttribute.needsUpdate = true;
    this.runtimeCounterAttribute.needsUpdate = true;
  }

  /** Creates a view for one concurrent emitter run; capacity is the run count. */
  createRuntime(index: Node<'uint'> | number): GPUEmitterInstanceRuntime {
    if (typeof index === 'number' && (index < 0 || index >= this.capacity)) {
      throw new Error(`GPU emitter instance index ${index} is outside capacity ${this.capacity}.`);
    }
    return new GPUEmitterInstanceRuntime(this, index);
  }

  upload(records: GPUEmitterInstanceRecord[]): void {
    if (records.length > this.capacity) {
      throw new Error(`GPU emitter instance buffer capacity ${this.capacity} exceeded by ${records.length} records.`);
    }

    this.reset();
    records.forEach((record, index) => this.writeRecord(index, record));
    this.floatAttribute.needsUpdate = true;
    this.uintAttribute.needsUpdate = true;
  }

  writeRecord(index: number, record: GPUEmitterInstanceRecord): void {
    if (index < 0 || index >= this.capacity) {
      throw new Error(`GPU emitter instance index ${index} is outside capacity ${this.capacity}.`);
    }

    writePackedVec4(this.floatData, index, EmitterFloatSlot.Timing, this.floatSlotCount, [
      record.startTime,
      record.lastSpawn,
      record.distanceCredit,
      record.elapsedTime,
    ]);
    writePackedVec4(this.floatData, index, EmitterFloatSlot.LastDistancePositionDuration, this.floatSlotCount, [
      record.lastDistancePosition.x,
      record.lastDistancePosition.y,
      record.lastDistancePosition.z,
      record.duration,
    ]);
    writePackedVec4(this.uintData, index, EmitterUintSlot.Identity, this.uintSlotCount, [
      record.active ? 1 : 0,
      record.parentSlot,
      record.parentGeneration,
      record.emitterIndex,
    ]);
    writePackedVec4(this.uintData, index, EmitterUintSlot.State, this.uintSlotCount, [
      record.runId,
      record.flags,
      record.firedBurstWords?.[0] ?? record.firedBurstsMask,
      0,
    ]);
    const burstWords = record.firedBurstWords ?? [record.firedBurstsMask];
    burstWords.slice(1, this.burstWordCount).forEach((word, overflowIndex) => {
      const offset =
        (index * this.uintSlotCount + BASE_UINT_SLOT_COUNT + Math.floor(overflowIndex / 4)) * 4 + (overflowIndex % 4);
      this.uintData[offset] = word;
    });
  }

  async readback(renderer: GPUReadbackRenderer): Promise<GPUEmitterInstanceRecord[]> {
    const [floatBuffer, uintBuffer] = await Promise.all([
      renderer.getArrayBufferAsync(this.floatAttribute),
      renderer.getArrayBufferAsync(this.uintAttribute),
    ]);
    const floats = new Float32Array(floatBuffer);
    const uints = new Uint32Array(uintBuffer);
    const records: GPUEmitterInstanceRecord[] = [];

    for (let index = 0; index < this.capacity; index += 1) {
      const identity = readPackedVec4(uints, index, EmitterUintSlot.Identity, this.uintSlotCount);
      const state = readPackedVec4(uints, index, EmitterUintSlot.State, this.uintSlotCount);
      if (identity[0] === 0) continue;

      const firedBurstWords = [
        state[2],
        ...Array.from({ length: this.burstWordCount - 1 }, (_, overflowIndex) => {
          const offset =
            (index * this.uintSlotCount + BASE_UINT_SLOT_COUNT + Math.floor(overflowIndex / 4)) * 4 +
            (overflowIndex % 4);
          return uints[offset];
        }),
      ];

      const timing = readPackedVec4(floats, index, EmitterFloatSlot.Timing, this.floatSlotCount);
      const distance = readPackedVec4(
        floats,
        index,
        EmitterFloatSlot.LastDistancePositionDuration,
        this.floatSlotCount,
      );

      records.push({
        active: true,
        parentSlot: identity[1],
        parentGeneration: identity[2],
        emitterIndex: identity[3],
        runId: state[0],
        flags: state[1],
        firedBurstsMask: firedBurstWords[0],
        firedBurstWords,
        startTime: timing[0],
        lastSpawn: timing[1],
        distanceCredit: timing[2],
        elapsedTime: timing[3],
        lastDistancePosition: new THREE.Vector3(distance[0], distance[1], distance[2]),
        duration: distance[3],
      });
    }

    return records;
  }
}
