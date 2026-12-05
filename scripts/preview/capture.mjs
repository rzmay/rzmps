import { cleanupSteps, closeBrowser, withDeadline } from '../process/lifecycle.utils.mjs';
import fs from 'node:fs/promises';
import { browserCleanup, browserArguments, browserLaunchOptions } from '../browser/launch.utils.mjs';
import { attachBrowserDiagnostics } from './browserDiagnostics.mjs';
import { randomUUID } from 'node:crypto';
import { Benchmarks } from '../../packages/rzmps/build/index.mjs';
import { startVideoStream } from './startVideoStream.mjs';
import { encodeVideo, finishStreamedVideo, containers } from './media.mjs';
import path from 'node:path';
import { preview } from 'vite';
import { preparePreviewBuild, previewViteConfig } from './build.mjs';
import { createCaptureWatchdog } from './captureWatchdog.utils.mjs';
import puppeteer, { PUPPETEER_REVISIONS } from 'puppeteer';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export function parseOptions(args) {
  const names = [
    'example',
    'backend',
    'frames',
    'interval',
    'warmup',
    'delta-time',
    'width',
    'height',
    'output',
    'seed',
    'scene',
    'scene-light-strength',
    'camera-position',
    'camera-target',
    'camera-fov',
    'example-options',
    'format',
    'duration',
    'fps',
    'crf',
    'timeout-ms',
    'init-timeout-ms',
    'progress-timeout-ms',
  ];
  const { values } = parseArgs({
    args,
    options: Object.fromEntries(names.map(name => [name, { type: 'string' }])),
  });
  function vector(name, fallback) {
    if (values[name] === undefined) return fallback;
    const components = values[name].split(',');
    if (components.length !== 3 || components.some(c => !c.trim() || !Number.isFinite(Number(c)))) {
      throw new Error(`--${name} must contain three finite comma-separated coordinates`);
    }
    return components.map(Number);
  }
  const exampleOptions = values['example-options'] === undefined ? undefined : JSON.parse(values['example-options']);
  if (
    exampleOptions !== undefined &&
    (!exampleOptions || Array.isArray(exampleOptions) || typeof exampleOptions !== 'object')
  )
    throw new Error('--example-options must be a JSON object');
  const options = {
    ...(exampleOptions === undefined ? {} : { exampleOptions }),
    example: values.example ?? 'fire',
    format: values.format ?? 'png',
    fps: Number(values.fps ?? 30),
    crf: Number(values.crf ?? 28),
    backend: values.backend ?? 'webgl',
    frames: Number(values.frames ?? 6),
    interval: Number(values.interval ?? 20),
    warmup: Number(values.warmup ?? 60),
    deltaTime: Number(values['delta-time'] ?? 1 / 60),
    width: Number(values.width ?? 800),
    height: Number(values.height ?? 600),
    seed: Number(values.seed ?? 1),
    timeoutMs: Number(values['timeout-ms'] ?? process.env.RZMPS_PREVIEW_TIMEOUT_MS ?? 1800000),
    initTimeoutMs: Number(values['init-timeout-ms'] ?? process.env.RZMPS_PREVIEW_INIT_TIMEOUT_MS ?? 120000),
    progressTimeoutMs: Number(values['progress-timeout-ms'] ?? process.env.RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS ?? 60000),
    scene: values.scene ?? null,
    sceneLightStrength:
      values['scene-light-strength'] === undefined ? undefined : Number(values['scene-light-strength']),
    cameraPosition: vector('camera-position', [8, 6, 12]),
    cameraTarget: vector('camera-target', [0, 2, 0]),
    cameraFov: Number(values['camera-fov'] ?? 50),
    output: path.resolve(
      import.meta.dirname,
      '../..',
      values.output ?? `tests/output/previews/${values.example ?? 'fire'}`,
    ),
  };
  if (options.format !== 'png' && !containers[options.format]) throw new Error('--format must be png, mp4 or webm');
  const video = options.format !== 'png';
  if (!Number.isFinite(options.fps) || options.fps <= 0 || options.fps > 120)
    throw new Error('--fps must be between 0 and 120');
  if (!Number.isFinite(options.crf) || options.crf < 0 || options.crf > 51)
    throw new Error('--crf must be between 0 and 51');
  if (video) {
    const duration = Number(values.duration ?? 4);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 30)
      throw new Error('--duration must be between 0 and 30 seconds');
    options.frames = Number(values.frames ?? Math.round(duration * options.fps));
    options.deltaTime = Number(values['delta-time'] ?? 1 / 60);
    options.interval = 1;
    options.duration = options.frames / options.fps;
    if (options.duration > 30) throw new Error('Video frame count exceeds 30 seconds at the requested fps');
    if (options.width % 2 || options.height % 2) throw new Error('Video dimensions must be even');
  }
  if (!['webgl', 'webgpu'].includes(options.backend)) throw new Error('--backend must be webgl or webgpu');
  for (const [key, flag] of [
    ['timeoutMs', 'timeout-ms'],
    ['initTimeoutMs', 'init-timeout-ms'],
    ['progressTimeoutMs', 'progress-timeout-ms'],
  ]) {
    if (!Number.isSafeInteger(options[key]) || options[key] <= 0 || options[key] > 2147483647)
      throw new Error(`--${flag} must be a positive timer-safe integer`);
  }
  if (
    options.sceneLightStrength !== undefined &&
    (!Number.isFinite(options.sceneLightStrength) || options.sceneLightStrength < 0)
  ) {
    throw new Error('--scene-light-strength must be a finite nonnegative number');
  }
  for (const key of ['frames', 'interval', 'width', 'height']) {
    if (!Number.isSafeInteger(options[key]) || options[key] <= 0)
      throw new Error(`--${key} must be a positive integer`);
  }
  if (!Number.isSafeInteger(options.warmup) || options.warmup < 0)
    throw new Error('--warmup must be a nonnegative integer');
  if (!Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff)
    throw new Error('--seed must be an unsigned 32-bit integer');
  if (!Number.isFinite(options.deltaTime) || options.deltaTime <= 0)
    throw new Error('--delta-time must be positive and finite');
  if (!Number.isFinite(options.cameraFov) || options.cameraFov <= 0 || options.cameraFov >= 180)
    throw new Error('--camera-fov must be between 0 and 180 degrees');
  if (options.cameraPosition.every((v, i) => v === options.cameraTarget[i]))
    throw new Error('Camera position and target must differ');
  const totalSteps =
    options.warmup + (options.frames - 1) * (video ? Math.ceil(1 / options.fps / options.deltaTime) : options.interval);
  if (options.frames > (video ? 3600 : 60) || options.width > 4096 || options.height > 4096 || totalSteps > 100000) {
    throw new Error('Preview exceeds limits: capture count, 4096px dimensions, 100000 total steps');
  }
  const columns = Math.min(3, options.frames);
  const sheetPixels = columns * options.width * Math.ceil(options.frames / columns) * (options.height + 30);
  if (!video && sheetPixels > 64000000)
    throw new Error('Contact sheet exceeds 64 megapixels; reduce frame count or dimensions');
  return options;
}

export async function capturePreview(options, { mode: requestedMode, reference = false, software = false } = {}) {
  const mode = requestedMode ?? (options.format === 'png' ? 'G' : 'H');
  if (!/^[A-H]$/.test(mode)) throw new Error('Capture benchmark mode must be A through H');
  if (mode === 'H' && options.format === 'png') throw new Error('Streaming capture requires mp4 or webm');
  const fullCapture = mode === 'G' || mode === 'H';
  const binaryVideo = options.format !== 'png' && mode === 'H';
  const metrics = new Benchmarks().start({ maxSamples: Math.max(256, options.frames * 16) });
  const record = (name, value) => metrics.record(`capture/${name}`, value, { type: 'span', unit: 'ms', domain: 'cpu' });
  const started = performance.now();
  let peakRSS = process.memoryUsage().rss;
  let videoStream;
  const diagnostics = { warnings: [], errors: [] };
  await fs.mkdir(options.output, { recursive: true });
  // Replace artifacts owned by this tool, preserving unrelated user files.
  for (const file of await fs.readdir(options.output)) {
    if (/^frame-\d+\.png$|^(contact-sheet|poster)\.png$|^preview\.(mp4|webm)$|^audio\.wav$/.test(file))
      await fs.unlink(path.join(options.output, file));
  }
  let server, browser, browserDiagnostics, primaryError, watchdog;
  const metadata = {
    ...options,
    status: 'initializing',
    determinism: {
      seededMathRandom: true,
      limitations: [
        'Particle IDs use crypto randomness; ID-seeded renderer choices can vary.',
        'Device/backend shader output and external scene inputs can vary.',
      ],
    },
    ...diagnostics,
  };
  try {
    const buildStarted = performance.now();
    const directory = await preparePreviewBuild();
    record('demoBuild', performance.now() - buildStarted);
    const viteConfig = { ...previewViteConfig, build: { outDir: directory } };
    const frameEndpoint = binaryVideo ? `/__rzmps_capture_${randomUUID()}` : undefined;
    if (binaryVideo) videoStream = startVideoStream(options);
    server = await preview({
      ...viteConfig,
      plugins: binaryVideo
        ? [
            {
              name: 'preview-video-stream',
              configurePreviewServer(previewServer) {
                previewServer.middlewares.use((request, response, next) => {
                  if (request.url?.split('?')[0] !== frameEndpoint) return next();
                  const begin = performance.now();
                  void videoStream.receive(request, response).finally(() => {
                    record('binaryReceiveAndEncoderBackpressure', performance.now() - begin);
                    peakRSS = Math.max(peakRSS, process.memoryUsage().rss);
                  });
                });
              },
            },
          ]
        : [],
      preview: { host: '127.0.0.1', port: 0 },
    });
    const address = server.httpServer.address();
    const args = browserArguments({
      vsync: reference,
      ...(software ? { software: true } : {}),
      // #region webgpu-preview
      backend: options.backend,
      // #endregion webgpu-preview
    });
    const launch = browserLaunchOptions('preview');
    const launchStarted = performance.now();
    let initExpired = false;
    let page;
    const initialize = async () => {
      browser = await puppeteer.launch({
        ...launch,
        timeout: options.initTimeoutMs,
        protocolTimeout: Math.max(launch.protocolTimeout ?? 0, options.timeoutMs, options.initTimeoutMs),
        headless: true,
        args,
        defaultViewport: { width: options.width, height: options.height, deviceScaleFactor: 1 },
      });
      if (initExpired) {
        await closeBrowser(browser, browserCleanup.browserMs);
        throw new Error('Browser launched after initialization deadline');
      }
      record('browserLaunch', performance.now() - launchStarted);
      metadata.browserVersion = await browser.version();
      if (process.env.CI === 'true' && !metadata.browserVersion.endsWith('/' + PUPPETEER_REVISIONS.chrome)) {
        throw new Error(`Expected pinned Chrome ${PUPPETEER_REVISIONS.chrome}; found ${metadata.browserVersion}`);
      }
      page = await browser.newPage();
      page.setDefaultTimeout(options.initTimeoutMs);
      console.log(
        `Preview limits: --init-timeout-ms=${options.initTimeoutMs} (RZMPS_PREVIEW_INIT_TIMEOUT_MS), ` +
          `--progress-timeout-ms=${options.progressTimeoutMs} (RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS), ` +
          `--timeout-ms=${options.timeoutMs} absolute (RZMPS_PREVIEW_TIMEOUT_MS); ` +
          `RZMPS_PREVIEW_SITE=${process.env.RZMPS_PREVIEW_SITE ?? '(cached local build)'}`,
      );
      console.log(
        `Capturing ${options.example}: requested ${options.backend}, ${options.format}, ` +
          `${options.frames} frames at ${options.width}x${options.height}`,
      );
      browserDiagnostics = await attachBrowserDiagnostics(browser, page, options, args, event =>
        watchdog?.report(event),
      );
      // #region webgpu-preview
      if (options.backend === 'webgpu' && videoStream)
        videoStream.onOperation = event => browserDiagnostics.report(event);
      // #endregion webgpu-preview
      await browserDiagnostics.snapshot();
      page.on('console', message => {
        if (['error', 'warn'].includes(message.type())) {
          diagnostics[message.type() === 'error' ? 'errors' : 'warnings'].push(message.text());
          console.warn(`[preview ${options.example}/${options.backend}] ${message.type()}: ${message.text()}`);
        }
      });
      page.on('pageerror', error => diagnostics.errors.push(error.message));
      page.on('requestfailed', request => diagnostics.errors.push(`${request.url()}: ${request.failure()?.errorText}`));
      page.on('response', response => {
        if (response.status() >= 400) diagnostics.errors.push(`${response.status()} ${response.url()}`);
      });
      await page.exposeFunction('rzmpsWriteFrame', async (index, _observation, data) => {
        const begin = performance.now();
        const bytes = Buffer.from(data.split(',')[1], 'base64');
        if (bytes.length < 100 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
          throw new Error('Invalid captured PNG');
        record('base64Decode', performance.now() - begin);
        if (mode !== 'F') {
          const writeStarted = performance.now();
          await fs.writeFile(path.join(options.output, `frame-${String(index).padStart(3, '0')}.png`), bytes);
          record('diskWrite', performance.now() - writeStarted);
        }
        browserDiagnostics.report({ phase: 'frame-complete', frame: index });
        peakRSS = Math.max(peakRSS, process.memoryUsage().rss);
      });
      browserDiagnostics.report({ phase: 'page-navigation' });
      await page.goto(`http://127.0.0.1:${address.port}/preview.html`, { waitUntil: 'networkidle0' });
      await page.waitForFunction(() => window.rzmpsPreview);
    };
    try {
      await withDeadline(initialize, options.initTimeoutMs, 'Preview browser initialization');
    } catch (error) {
      initExpired = true;
      throw error;
    }
    record('preparation', performance.now() - started);
    const captureStarted = performance.now();
    watchdog = createCaptureWatchdog(options, {
      heartbeat: state => {
        if (browserDiagnostics) browserDiagnostics.state.capture = state;
        console.log(`[preview ${options.example}/${options.backend}] ${JSON.stringify(state)}`);
      },
    });
    const result = await watchdog.run(() =>
      page.evaluate(options => window.rzmpsPreview.capture(options), {
        ...options,
        streamFrames: true,
        captureMode: mode,
        probeCodecs: requestedMode !== undefined,
        referenceCapture: reference,
        frameEndpoint,
      }),
    );
    browserDiagnostics.state.capture = watchdog.snapshot();
    record('captureWall', performance.now() - captureStarted);
    async function png(file, data) {
      const buffer = Buffer.from(data.split(',')[1], 'base64');
      if (buffer.length < 100 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
        throw new Error(`Invalid PNG: ${file}`);
      await fs.writeFile(path.join(options.output, file), buffer);
    }
    for (const [index, frame] of result.frames.entries()) {
      if (frame.data) await png(`frame-${String(index).padStart(3, '0')}.png`, frame.data);
    }
    if (result.contactSheet) await png('contact-sheet.png', result.contactSheet);
    if (result.audio) await fs.writeFile(path.join(options.output, 'audio.wav'), Buffer.from(result.audio, 'base64'));
    const encodingStarted = performance.now();
    // #region webgpu-preview
    if (options.backend === 'webgpu') browserDiagnostics.report({ phase: 'encoding-start' });
    // #endregion webgpu-preview
    if (binaryVideo) {
      const drainStarted = performance.now();
      await withDeadline(() => videoStream.finish(), 180000, 'Finishing video encoding');
      record('encoderDrain', performance.now() - drainStarted);
    }
    if (fullCapture && options.format !== 'png')
      metadata.video = await (binaryVideo ? finishStreamedVideo : encodeVideo)({
        ...options,
        audio: !!result.audio,
        recordTiming: record,
      });
    record('finalEncodingMuxAndValidation', performance.now() - encodingStarted);
    // #region webgpu-preview
    if (options.backend === 'webgpu') browserDiagnostics.report({ phase: 'encoding-complete' });
    // #endregion webgpu-preview
    Object.assign(metadata, {
      status: 'complete',
      captureMode: mode ?? 'G',
      referenceCapture: reference,
      measurement: result.measurement,
      preparationMeasurement: result.preparationMeasurement,
      hostMeasurement: metrics.stop(),
      peakNodeRSS: peakRSS,
      totalWallMs: performance.now() - started,
      scene: result.scene ?? options.scene,
      actualBackend: result.backend,
      audio: !!result.audio,
      captures: result.frames.map(({ data, ...rest }) => rest),
      camera: result.camera,
      rendererInfo: result.rendererInfo,
      graphics: result.graphics,
      codecSupport: result.codecSupport,
      childValidation: result.childValidation,
      frameValidation: result.frameValidation,
      shaderBindings: Object.values(
        (result.shaderBindings ?? []).reduce((stages, entry) => {
          const key = `${entry.stage}:${entry.name}`;
          const stage = (stages[key] ??= { stage: entry.stage, name: entry.name, pipelines: 0, maxStorageBuffers: 0 });
          stage.pipelines += 1;
          stage.maxStorageBuffers = Math.max(stage.maxStorageBuffers, entry.storageBuffers);
          return stages;
        }, {}),
      ),
      userAgent: result.userAgent,
    });
    if (diagnostics.errors.length) throw new Error(`Browser errors: ${diagnostics.errors.join('\n')}`);
    if (options.format !== 'png')
      for (const file of await fs.readdir(options.output)) {
        if (/^frame-\d+\.png$/.test(file)) await fs.unlink(path.join(options.output, file));
      }
    console.log(`Captured ${options.frames} ${options.backend} frames in ${options.output}`);
    return metadata;
  } catch (error) {
    primaryError = error;
    metadata.status = 'failed';
    if (watchdog && browserDiagnostics) browserDiagnostics.state.capture = watchdog.snapshot();
    diagnostics.errors.push(error.stack ?? error.message);
    console.error(
      `[preview ${options.example}/${options.backend}] FAILED at ${JSON.stringify(browserDiagnostics?.state.progress)}`,
    );
    if (process.env.RZMPS_PREVIEW_VERBOSE === 'true')
      console.error(browserDiagnostics?.state.chromium.slice(-12000) ?? 'No Chromium stderr was captured.');
    throw error;
  } finally {
    await cleanupSteps(
      [
        {
          name: 'Closing video encoder',
          run: () => withDeadline(() => videoStream?.abort(), browserCleanup.browserMs, 'Aborting video encoder'),
        },
        { name: 'Closing preview browser', run: () => closeBrowser(browser, browserCleanup.browserMs) },
        {
          name: 'Closing preview server',
          run: () => withDeadline(() => server?.close(), browserCleanup.serverMs, 'Closing preview server'),
        },
        {
          name: 'Saving preview diagnostics',
          run: async () => {
            if (browserDiagnostics) {
              metadata.browserDiagnostics = browserDiagnostics.state;
              await browserDiagnostics.save();
            }
            await fs.writeFile(path.join(options.output, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
          },
        },
      ],
      primaryError,
      (name, error) => console.error(`${name}: ${error.message}`),
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await capturePreview(parseOptions(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
