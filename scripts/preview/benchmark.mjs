import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { capturePreview, parseOptions } from './capture.mjs';
import { discoverExamples } from '../../apps/docs/scripts/examples.mjs';
import { previewArguments } from '../../apps/docs/scripts/preview-settings.mjs';
import { browserArguments } from '../browser/launch.utils.mjs';

const { values } = parseArgs({
  options: {
    example: { type: 'string', multiple: true },
    modes: { type: 'string', default: 'ABCDEFGH' },
    software: { type: 'boolean', default: false },
    frames: { type: 'string', default: '60' },
    seconds: { type: 'string' },
    width: { type: 'string' },
    height: { type: 'string' },
    warmup: { type: 'string' },
    backend: { type: 'string' },
    scene: { type: 'string' },
    seed: { type: 'string', default: '1' },
    fps: { type: 'string' },
    format: { type: 'string', default: 'mp4' },
    'timeout-ms': { type: 'string' },
    reference: { type: 'boolean', default: false },
    output: { type: 'string', default: 'tests/output/preview-benchmark' },
  },
});
if (!/^[A-H]+$/.test(values.modes) || new Set(values.modes).size !== values.modes.length)
  throw new Error('--modes must contain unique letters A through H');
if (values.format === 'png')
  throw new Error('The A-H video benchmark requires mp4 or webm; use preview for PNG capture');
const output = path.resolve(values.output);
await fs.mkdir(output, { recursive: true });
const examples = discoverExamples();
const rows = [];
for (const id of values.example ?? ['fire']) {
  const example = examples.find(entry => entry.id === id);
  if (!example) throw new Error(`Unknown example ${id}`);
  for (const mode of values.modes) {
    const directory = path.join(output, `${id}-${mode}${values.reference ? '-reference' : ''}`);
    const overrides = ['width', 'height', 'warmup', 'backend', 'scene', 'seed', 'fps', 'format', 'timeout-ms'].flatMap(
      key => (values[key] === undefined ? [] : [`--${key}`, values[key]]),
    );
    const base = parseOptions([...previewArguments(example, directory), ...overrides]);
    const frames = values.seconds === undefined ? Number(values.frames) : Math.round(Number(values.seconds) * base.fps);
    const options = parseOptions([...previewArguments(example, directory), ...overrides, '--frames', String(frames)]);
    console.log(
      `[capture benchmark] ${id} mode ${mode}: ${frames} frames, ` +
        `${options.backend}, ${options.width}x${options.height}`,
    );
    const result = await capturePreview(options, { mode, reference: values.reference, software: values.software });
    const frame = result.measurement.metrics['capture/frame'];
    const finalize = result.hostMeasurement.metrics['capture/finalEncodingMuxAndValidation'].mean;
    const row = {
      example: id,
      mode,
      reference: values.reference,
      software: values.software,
      meanMs: frame.mean,
      p95Ms: frame.p95,
      captureFPS: frame.mean > 0 ? 1000 / frame.mean : null,
      projectedVideoCaptureSeconds: (frame.mean * (example.previewSettings?.duration ?? 4) * options.fps) / 1000,
      completedPipelineMs: frame.sum + finalize,
      completedPipelineFPS: (options.frames * 1000) / (frame.sum + finalize),
      totalWallMs: result.totalWallMs,
      peakNodeRSS: result.peakNodeRSS,
      frames: options.frames,
      width: options.width,
      height: options.height,
      fps: options.fps,
      backend: options.backend,
      scene: result.scene,
      seed: options.seed,
      camera: result.camera,
      browser: result.browserDiagnostics.environment,
      gpu: result.browserDiagnostics.systemInfo?.gpu,
      graphics: result.graphics,
      codecSupport: result.codecSupport,
      browserMetrics: result.measurement,
      browserPreparation: result.preparationMeasurement,
      hostMetrics: result.hostMeasurement,
      browserFlags: result.browserDiagnostics.environment.args,
      benchmarkFlags: browserArguments({ profile: 'benchmark' }),
    };
    rows.push(row);
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(rows, null, 2) + '\n');
    const table = [
      '| Preset | Mode | Mean ms | p95 ms | Frames/s | Total seconds |',
      '| --- | --- | ---: | ---: | ---: | ---: |',
      ...rows.map(
        entry =>
          `| ${entry.example} | ${entry.mode}${entry.reference ? ' reference' : ''} | ${entry.meanMs.toFixed(2)} | ` +
          `${entry.p95Ms.toFixed(2)} | ${entry.captureFPS?.toFixed(2)} | ${(entry.totalWallMs / 1000).toFixed(2)} |`,
      ),
    ];
    await fs.writeFile(
      path.join(output, 'report.md'),
      table.join('\n') +
        '\n\n' +
        'Frame intervals are measured directly. Stage spans can overlap and must not be added.\n' +
        'Render submission is CPU work; C fences GPU completion, while D–H include implicit readback waits.\n' +
        'Host encoding overlaps H capture; final encoding/mux/validation measures only its remaining tail.\n' +
        'Node RSS is sampled at frame boundaries, not a whole-machine or browser GPU memory peak.\n',
    );
  }
}
console.log(`Capture benchmark reports: ${output}`);
