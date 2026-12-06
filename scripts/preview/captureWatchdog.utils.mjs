import { withDeadline } from '../process/lifecycle.utils.mjs';

const initializationStages = [
  'renderer-ready',
  'scene-ready',
  'example-ready',
  'assets-ready',
  'initial-render-complete',
  'warmup-complete',
];

/** Only completed work extends the idle deadline; diagnostic traffic never does. */
export function createCaptureWatchdog(options, { now = () => performance.now(), heartbeat = () => {} } = {}) {
  const started = now();
  let lastProgress = started,
    phase = 'capture-start',
    stage = 'initialization',
    frame = -1,
    warmupStep = 0,
    initStage = -1,
    gpuPreparation = false,
    completedSubmissions = 0,
    firstFrameTime = null,
    lastFrameTime = null;
  const completions = new Set();
  const pending = new Map();
  const graphs = new Map();
  const operations = new Map();
  const samples = [{ time: started, frames: 0 }];
  function report(event) {
    phase = event.phase;
    if (phase === 'warmup' || phase === 'warmup-progress') stage = 'warmup';
    if (phase === 'frame-render' || phase === 'frame-complete') stage = 'capture';
    if (phase === 'encoding-start') stage = 'encoding';
    if (phase === 'encoding-complete') stage = 'complete';
    let advanced = false;
    if (phase === 'gpu-preparation') gpuPreparation = true;
    if (phase === 'gpu-prepared' && gpuPreparation) {
      gpuPreparation = false;
      advanced = true;
    }
    if (phase === 'pipeline-start' && Number.isSafeInteger(event.pipelineId) && pending.size < 128)
      pending.set(event.pipelineId, event.label ?? 'unnamed pipeline');
    if (phase === 'pipeline-ready' || phase === 'pipeline-failed') pending.delete(event.pipelineId);
    if (phase === 'graph-start') graphs.set(event.graphId, event.name);
    if (phase === 'graph-ready' || phase === 'graph-failed') graphs.delete(event.graphId);
    if (phase === 'operation-start') operations.set(event.operationId, event.operation);
    if (phase === 'operation-ready' || phase === 'operation-failed') operations.delete(event.operationId);
    const completed =
      phase === 'pipeline-ready'
        ? event.pipelineId
        : phase === 'shader-ready'
          ? event.shader
          : phase === 'graph-ready'
            ? event.graphId
            : phase === 'operation-ready'
              ? event.operationId
              : null;
    if (Number.isSafeInteger(completed) && completed > 0) {
      const key = `${phase}:${completed}`;
      if (!completions.has(key)) {
        completions.add(key);
        advanced = true;
      }
    }
    if (
      (phase === 'queue-complete' || phase === 'queue-checkpoint') &&
      Number.isSafeInteger(event.submissions) &&
      event.submissions > completedSubmissions
    ) {
      completedSubmissions = event.submissions;
      advanced = true;
    }
    if (event.phase === 'frame-complete' && Number.isSafeInteger(event.frame) && event.frame > frame) {
      frame = event.frame;
      const time = now();
      firstFrameTime ??= time;
      lastFrameTime = time;
      samples.push({ time, frames: frame + 1 });
      while (samples.length > 2 && samples[1].time < time - 10000) samples.shift();
      advanced = true;
    }
    if (event.phase === 'warmup-progress' && Number.isSafeInteger(event.step) && event.step > warmupStep) {
      warmupStep = event.step;
      advanced = true;
    }
    const initialized = initializationStages.indexOf(event.phase);
    if (frame < 0 && initialized > initStage) {
      initStage = initialized;
      advanced = true;
    }
    if (advanced) lastProgress = now();
    return advanced;
  }
  // Whole-capture throughput at the last completed frame, not the rolling rate: one slow compile must not end a
  // healthy capture early, and an unfinished frame is left to the inactivity and absolute limits.
  function projected() {
    if (frame < 1 || lastFrameTime <= firstFrameTime) return null;
    return lastFrameTime - started + ((options.frames - frame - 1) * (lastFrameTime - firstFrameTime)) / frame;
  }
  function snapshot() {
    const time = now();
    const first = samples[0];
    const fps = frame < 0 ? 0 : ((frame + 1 - first.frames) * 1000) / Math.max(1, time - first.time);
    return {
      phase,
      elapsedMs: time - started,
      idleMs: time - lastProgress,
      stage: gpuPreparation ? 'shader preparation' : stage,
      pendingPipelines: [...pending.values()].slice(0, 4),
      pendingGraphs: [...graphs.values()].slice(0, 4),
      pendingOperations: [...operations.values()].slice(0, 8),
      completedFrames: frame + 1,
      totalFrames: options.frames,
      rollingFPS: fps,
      etaMs: fps > 0 ? (Math.max(0, options.frames - frame - 1) / fps) * 1000 : null,
      projectedMs: projected(),
    };
  }
  return {
    report,
    snapshot,
    async run(operation) {
      let idleTimer, heartbeatTimer;
      const idle = new Promise((_, reject) => {
        const check = () => {
          const state = snapshot();
          // Successful compilation renews preparation inactivity, while the absolute limit never moves.
          const budget = gpuPreparation ? (options.initTimeoutMs ?? 120000) : options.progressTimeoutMs;
          const remaining = budget - state.idleMs;
          const failure = gpuPreparation
            ? 'GPU preparation timed out with no meaningful progress'
            : 'made no meaningful progress';
          const pendingNames =
            [...state.pendingPipelines, ...state.pendingGraphs, ...state.pendingOperations].join(', ') || 'none';
          if (remaining <= 0)
            reject(
              new Error(
                `Preview ${failure} ` +
                  `for ${budget}ms ` +
                  `(${state.phase}, ` +
                  `${state.completedFrames}/${options.frames} frames; pending: ${pendingNames})`,
              ),
            );
          else idleTimer = setTimeout(check, remaining);
        };
        idleTimer = setTimeout(check, options.progressTimeoutMs);
      });
      // Healthy but slow captures continue while their projection fits; a known overrun ends early and is labeled.
      const budget = new Promise((_, reject) => {
        heartbeatTimer = setInterval(() => {
          const state = snapshot();
          heartbeat(state);
          const minimumFrames = Math.max(2, Math.ceil(options.frames * 0.2));
          if (
            state.completedFrames >= minimumFrames &&
            state.completedFrames < options.frames &&
            state.projectedMs > options.timeoutMs
          )
            reject(
              new Error(
                `Preview capture budget insufficient: projected ${Math.round(state.projectedMs / 60000)} minutes ` +
                  `exceeds the ${Math.round(options.timeoutMs / 60000)}-minute absolute limit ` +
                  `(${state.completedFrames}/${options.frames} frames progressing; not a stall)`,
              ),
            );
        }, 10000);
      });
      try {
        return await withDeadline(
          () => Promise.race([Promise.resolve().then(operation), idle, budget]),
          options.timeoutMs,
          'Absolute preview capture',
        );
      } finally {
        clearTimeout(idleTimer);
        clearInterval(heartbeatTimer);
      }
    },
  };
}
