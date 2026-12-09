let gpuDynamicValueResolution = 16;
let gpuInitialBufferSize = 256;
let gpuReadbackRate = 24;
let gpuEventBufferCapacity = 4096;
let gpuSelectiveReadbackPoolSize = 8;
let boidRangeInfluenceThreshold = 1e-6;

/** Process-wide defaults and tuning controls shared by all particle systems.
 * Set through ParticleSystem.Settings or import this class internally.
 */
class GlobalSettings {
  static get GPU_DYNAMIC_VALUE_RESOLUTION() {
    return gpuDynamicValueResolution;
  }
  static set GPU_DYNAMIC_VALUE_RESOLUTION(value: number) {
    gpuDynamicValueResolution = value;
  }
  static get GPU_INITIAL_BUFFER_SIZE() {
    return gpuInitialBufferSize;
  }
  static set GPU_INITIAL_BUFFER_SIZE(value: number) {
    gpuInitialBufferSize = value;
  }
  static get GPU_READBACK_RATE() {
    return gpuReadbackRate;
  }
  static set GPU_READBACK_RATE(value: number) {
    gpuReadbackRate = value;
  }
  static get GPU_EVENT_BUFFER_CAPACITY() {
    return gpuEventBufferCapacity;
  }
  static set GPU_EVENT_BUFFER_CAPACITY(value: number) {
    gpuEventBufferCapacity = value;
  }
  static get GPU_SELECTIVE_READBACK_POOL_SIZE() {
    return gpuSelectiveReadbackPoolSize;
  }
  static set GPU_SELECTIVE_READBACK_POOL_SIZE(value: number) {
    gpuSelectiveReadbackPoolSize = value;
  }
  static get BOID_RANGE_INFLUENCE_THRESHOLD() {
    return boidRangeInfluenceThreshold;
  }
  static set BOID_RANGE_INFLUENCE_THRESHOLD(value: number) {
    boidRangeInfluenceThreshold = value;
  }
}

export default GlobalSettings;
