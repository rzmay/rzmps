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
    frame = -1,
    warmupStep = 0,
    initStage = -1,
    gpuPreparation = null;
  const samples = [{ time: started, frames: 0 }];
  function report(event) {
    phase = event.phase;
    if (phase === 'gpu-preparation' && gpuPreparation === null) gpuPreparation = now();
    if (phase === 'gpu-prepared') gpuPreparation = null;
    let advanced = false;
    if (event.phase === 'frame-complete' && Number.isSafeInteger(event.frame) && event.frame > frame) {
      frame = event.frame;
      const time = now();
      samples.push({ time, frames: frame + 1 });
      while (samples.length > 2 && samples[1].time < time - 10000) samples.shift();
      advanced = true;
    }
    if (event.phase === 'warmup-progress' && Number.isSafeInteger(event.step) && event.step > warmupStep) {
      warmupStep = event.step;
      advanced = true;
    }
    const stage = initializationStages.indexOf(event.phase);
    if (frame < 0 && stage > initStage) {
      initStage = stage;
      advanced = true;
    }
    if (advanced) lastProgress = now();
    return advanced;
  }
  function snapshot() {
    const time = now();
    const first = samples[0];
    const fps = frame < 0 ? 0 : ((frame + 1 - first.frames) * 1000) / Math.max(1, time - first.time);
    return {
      phase,
      elapsedMs: time - started,
      idleMs: time - lastProgress,
      completedFrames: frame + 1,
      totalFrames: options.frames,
      rollingFPS: fps,
      etaMs: fps > 0 ? (Math.max(0, options.frames - frame - 1) / fps) * 1000 : null,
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
          // Cold shader/driver preparation has one bounded initialization budget, not a frame-idle budget.
          const remaining =
            gpuPreparation === null
              ? options.progressTimeoutMs - state.idleMs
              : (options.initTimeoutMs ?? 120000) - (now() - gpuPreparation);
          if (remaining <= 0)
            reject(
              new Error(
                `Preview ${gpuPreparation === null ? 'made no meaningful progress' : 'GPU preparation timed out'} ` +
                  `for ${gpuPreparation === null ? options.progressTimeoutMs : (options.initTimeoutMs ?? 120000)}ms ` +
                  `(${state.phase}, ` +
                  `${state.completedFrames}/${options.frames} frames)`,
              ),
            );
          else idleTimer = setTimeout(check, remaining);
        };
        idleTimer = setTimeout(check, options.progressTimeoutMs);
      });
      heartbeatTimer = setInterval(() => heartbeat(snapshot()), 10000);
      try {
        return await withDeadline(
          () => Promise.race([Promise.resolve().then(operation), idle]),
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
