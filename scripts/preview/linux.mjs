import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createCaptureWatchdog } from './captureWatchdog.utils.mjs';
import { closeBrowser } from '../process/lifecycle.utils.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { browserArguments, browserLaunchOptions } from '../browser/launch.utils.mjs';
import { attachBrowserDiagnostics } from './browserDiagnostics.mjs';

async function runInLinux() {
  const puppeteer = createRequire('/home/pptruser/package.json')('puppeteer');
  const options = JSON.parse(await fs.readFile('/options.json', 'utf8'));
  const binaryVideo = options.format !== 'png';
  let framesReceived = 0;
  let diagnostics;
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
  };
  const server = http.createServer(async (req, res) => {
    try {
      if (binaryVideo && req.url?.startsWith('/__rzmps_frames?')) {
        const frame = Number(new URL(req.url, 'http://localhost').searchParams.get('frame'));
        if (req.method !== 'POST' || frame !== framesReceived || frame >= options.frames) {
          res.writeHead(400).end('Invalid frame');
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > options.width * options.height * 4 + 1024 * 1024) throw new Error('Frame too large');
          chunks.push(chunk);
        }
        await fs.writeFile(`/output/frame-${String(frame).padStart(3, '0')}.png`, Buffer.concat(chunks));
        framesReceived++;
        diagnostics.report({ phase: 'frame-complete', frame });
        res.writeHead(200).end('ok');
        return;
      }
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = path.resolve('/site', '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!file.startsWith('/site/')) {
        res.writeHead(404).end();
        return;
      }
      const bytes = await fs.readFile(file);
      res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
      res.end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  const watchdog = createCaptureWatchdog(options, { heartbeat: state => console.log(JSON.stringify(state)) });
  try {
    const args = browserArguments({ platform: 'linux', ci: true, backend: options.backend, vsync: false });
    browser = await puppeteer.launch({
      ...browserLaunchOptions('preview'),
      headless: true,
      timeout: options.initTimeoutMs,
      protocolTimeout: options.timeoutMs,
      args,
      defaultViewport: { width: options.width, height: options.height, deviceScaleFactor: 1 },
    });
    const page = await browser.newPage();
    diagnostics = await attachBrowserDiagnostics(browser, page, options, args, event => watchdog.report(event));
    await diagnostics.snapshot();
    page.on('console', message => {
      if (['warn', 'error'].includes(message.type())) console.warn(`[browser ${message.type()}] ${message.text()}`);
    });
    page.on('pageerror', error => diagnostics.report({ phase: 'page-error', message: error.stack }));
    // Video capture streams PNGs instead of returning their data in result.frames.
    await page.exposeFunction('rzmpsWriteFrame', async (index, _observation, data) => {
      await fs.writeFile(
        `/output/frame-${String(index).padStart(3, '0')}.png`,
        Buffer.from(data.split(',')[1], 'base64'),
      );
      diagnostics.report({ phase: 'frame-complete', frame: index });
    });
    diagnostics.report({ phase: 'page-navigation' });
    await page.goto(`http://127.0.0.1:${server.address().port}/preview.html`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => window.rzmpsPreview);
    const result = await watchdog.run(() =>
      page.evaluate(
        options =>
          window.rzmpsPreview.capture({
            ...options,
            streamFrames: true,
            ...(options.format !== 'png' ? { captureMode: 'H', frameEndpoint: '/__rzmps_frames' } : {}),
          }),
        options,
      ),
    );
    diagnostics.state.capture = watchdog.snapshot();
    if (result.backend !== options.backend) throw new Error('Requested rendering backend was not used');
    const { frames, contactSheet, audio, ...metadata } = result;
    if (audio) await fs.writeFile('/output/audio.wav', Buffer.from(audio, 'base64'));
    await fs.writeFile(
      '/output/result.json',
      JSON.stringify({ ...metadata, audio: !!audio, captures: frames.map(({ data, ...frame }) => frame) }, null, 2) +
        '\n',
    );
    console.log(`PASS: ${options.example}, ${result.backend}, ${frames.length} frame(s)`);
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  } finally {
    if (diagnostics) diagnostics.state.capture = watchdog.snapshot();
    await diagnostics?.save();
    await closeBrowser(browser, 5000).catch(error => console.error(error.message));
    await new Promise(resolve => server.close(resolve));
  }
}

async function reproduce() {
  const root = path.resolve(import.meta.dirname, '../..');
  const argv = process.argv.slice(2);
  let site;
  const siteIndex = argv.indexOf('--site');
  if (siteIndex >= 0) {
    if (!argv[siteIndex + 1]) throw new Error('--site requires a production bundle directory');
    site = path.resolve(root, argv.splice(siteIndex, 2)[1]);
  }
  const { parseOptions } = await import('./capture.mjs');
  const { discoverExamples } = await import('../../apps/docs/scripts/examples.mjs');
  const { previewArguments } = await import('../../apps/docs/scripts/preview-settings.mjs');
  const exampleIndex = argv.indexOf('--example');
  const example = discoverExamples()
    .concat([
      { id: 'gpuBenchmark', previewSettings: { backend: 'webgpu' } },
      { id: 'gpuKill', previewSettings: { backend: 'webgpu' } },
      { id: 'gpuLightReadback', previewSettings: { backend: 'webgpu' } },
    ])
    .find(entry => entry.id === (exampleIndex >= 0 ? argv[exampleIndex + 1] : 'fireflies'));
  if (!example) throw new Error('Unknown example');
  const defaults = parseOptions(previewArguments(example, path.join(root, 'tests/output/preview-linux')));
  // parseArgs keeps the last scalar option, including inline negative vectors from preset metadata.
  const options = parseOptions([...previewArguments(example, defaults.output), ...argv]);
  await fs.mkdir(options.output, { recursive: true });
  for (const file of await fs.readdir(options.output))
    if (/^frame-\d+\.png$|^(poster|contact-sheet)\.png$|^preview\.(mp4|webm)$|^audio\.wav$|^result\.json$/.test(file))
      await fs.rm(path.join(options.output, file));
  const { preparePreviewBuild } = await import('./build.mjs');
  site = await preparePreviewBuild(site ? { site } : { output: path.join(options.output, 'site') });
  const configuration = path.join(options.output, 'options.json');
  await fs.writeFile(configuration, JSON.stringify({ ...options, output: '/output' }));
  const version = createRequire(import.meta.url)('puppeteer/package.json').version;
  const image = `ghcr.io/puppeteer/puppeteer:${version}`;
  const container = `rzmps-preview-${randomUUID()}`;
  const args = [
    'run',
    '--name',
    container,
    '--rm',
    '--platform',
    'linux/amd64',
    '--cpus',
    '2',
    '--memory',
    '7g',
    '--shm-size',
    '1g',
    '--user',
    '0',
    '--env',
    'PUPPETEER_CACHE_DIR=/home/pptruser/.cache/puppeteer',
    '--env',
    'CI=true',
    '--mount',
    `type=bind,source=${site},target=/site,readonly`,
    '--mount',
    `type=bind,source=${path.resolve(import.meta.dirname, '..')},target=/tools,readonly`,
    '--mount',
    `type=bind,source=${configuration},target=/options.json,readonly`,
    '--mount',
    `type=bind,source=${options.output},target=/output`,
    '--entrypoint',
    'node',
    image,
    '/tools/preview/linux.mjs',
    '--inside-container',
  ];
  console.log(`Reproducing on Linux/amd64 with ${image}. Docker/emulation differs from a native GitHub runner.`);
  const child = spawn('docker', args, { stdio: 'inherit' });
  let timer;
  try {
    timer = setTimeout(
      () => {
        child.kill('SIGTERM');
      },
      options.timeoutMs + options.initTimeoutMs + 10000,
    );
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (code !== 0) throw new Error(`Linux reproduction failed (exit ${code}); diagnostics: ${options.output}`);
    if (options.format !== 'png') {
      console.log(`Encoding ${options.example}: ${options.frames} completed frames`);
      const { encodeVideo } = await import('./media.mjs');
      const metadataFile = path.join(options.output, 'result.json');
      const metadata = JSON.parse(await fs.readFile(metadataFile, 'utf8'));
      const encodingStarted = performance.now();
      metadata.video = await encodeVideo({ ...options, audio: metadata.audio });
      metadata.encodingMs = performance.now() - encodingStarted;
      await fs.writeFile(metadataFile, JSON.stringify(metadata, null, 2) + '\n');
    }
  } finally {
    clearTimeout(timer);
    spawnSync('docker', ['rm', '--force', container], { stdio: 'ignore', timeout: 10000 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--inside-container')) await runInLinux();
    else await reproduce();
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  }
}
