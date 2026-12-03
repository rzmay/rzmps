import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { preview } from 'vite';

const { values } = parseArgs({
  options: {
    dist: { type: 'string' },
    output: { type: 'string' },
    selection: { type: 'string', default: 'reported' },
    'simulation-clock': { type: 'string', default: 'wall' },
    open: { type: 'boolean' },
    headed: { type: 'boolean' },
    vsync: { type: 'boolean' },
  },
});
const selection = values.selection;
const simulationClock = values['simulation-clock'];
if (!['pr', 'reported', 'full'].includes(selection)) throw new Error(`Unknown benchmark selection: ${selection}`);
if (!['fixed', 'wall'].includes(simulationClock)) throw new Error(`Unknown simulation clock: ${simulationClock}`);
const profile = process.env.RZMPS_BENCHMARK_PROFILE ?? 'default';
const ciProfile = profile === 'ci';

const host = '127.0.0.1';
const port = Number(process.env.RZMPS_BENCHMARK_PORT ?? 0);
const durationMs = Number(process.env.RZMPS_BENCHMARK_DURATION_MS ?? (ciProfile ? 1500 : 4000));
const warmupMs = Number(process.env.RZMPS_BENCHMARK_WARMUP_MS ?? (ciProfile ? 500 : 1000));
const timeoutMs = Number(process.env.RZMPS_BENCHMARK_TIMEOUT_MS ?? 180_000);
const openBrowser = values.open || values.headed;
const useVsync = values.vsync;
const pacingMode = useVsync ? 'vsync' : 'uncapped';
const viewport = {
  width: Number(process.env.RZMPS_BENCHMARK_WIDTH ?? (ciProfile ? 640 : 1280)),
  height: Number(process.env.RZMPS_BENCHMARK_HEIGHT ?? (ciProfile ? 360 : 720)),
};
const demoRoot = fileURLToPath(new URL('..', import.meta.url));

function formatNumber(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
}

function getChromeArgs() {
  const args = [
    '--disable-dev-shm-usage',
    '--enable-precise-memory-info',
    '--enable-unsafe-webgpu',
  ];

  if (process.env.CI === 'true') {
    args.push(
      '--no-sandbox',
      '--disable-setuid-sandbox',
    );
  }
  if (process.env.CI === 'true' && process.platform === 'linux') {
    args.push(
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--use-webgpu-adapter=swiftshader',
      '--use-gpu-in-tests',
      '--disable-gpu-watchdog',
      '--js-flags=--no-maglev',
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--disable-vulkan-surface',
    );
  } else {
    args.push('--use-angle=default');
  }

  if (!useVsync) {
    args.push(
      '--disable-frame-rate-limit',
      '--disable-gpu-vsync',
    );
  }

  return args;
}

function collectNodeHardware() {
  const cpus = os.cpus();
  const firstCpu = cpus[0];

  return {
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: firstCpu?.model ?? 'unknown',
    logicalCores: cpus.length,
    totalMemoryGB: os.totalmem() / (1024 ** 3),
  };
}

async function collectBrowserHardware(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    let webglVendor = 'unknown';
    let webglRenderer = 'unknown';

    if (gl) {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        webglVendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
        webglRenderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      } else {
        webglVendor = gl.getParameter(gl.VENDOR);
        webglRenderer = gl.getParameter(gl.RENDERER);
      }
    }

    return {
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemoryGB: navigator.deviceMemory,
      devicePixelRatio: window.devicePixelRatio,
      webglVendor,
      webglRenderer,
    };
  });
}

async function runBenchmark() {
  const server = await preview({
    configFile: false,
    root: demoRoot,
    build: { outDir: path.resolve(values.dist ?? path.join(demoRoot, 'dist')) },
    preview: { host, port, strictPort: true },
  });
  const parameters = new URLSearchParams({ benchmark: '1', durationMs, warmupMs, selection, simulationClock });
  const entry = values.dist ? 'benchmark.html' : '';
  const url = `http://${host}:${server.httpServer.address().port}/${entry}?${parameters}`;
  let browser;
  let pageError;

  try {
    browser = await puppeteer.launch({
      headless: openBrowser ? false : 'new',
      args: getChromeArgs(),
      defaultViewport: viewport,
    });

    const page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') {
        console.error(`[browser ${message.type()}] ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => {
      pageError = error;
      console.error(`[browser pageerror] ${error.stack ?? error.message}`);
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const browserHardware = await collectBrowserHardware(page);
    try {
      await page.waitForFunction(
        'window.__RZMPS_BENCHMARK_DONE__ === true',
        { timeout: timeoutMs },
      );
    } catch (error) {
      if (pageError) {
        throw pageError;
      }

      const progress = await page.evaluate(() => ({
        activeCase: document.querySelector('.benchmark-status span')?.textContent,
        status: document.querySelector('.benchmark-status small')?.textContent,
        results: window.__RZMPS_BENCHMARK_RESULTS__ ?? [],
      })).catch(() => null);

      if (progress) {
        console.error('Benchmark timed out with page progress:');
        console.error(JSON.stringify(progress, null, 2));
      }

      throw error;
    }

    const results = await page.evaluate(() => window.__RZMPS_BENCHMARK_RESULTS__ ?? []);
    if (pageError) throw pageError;
    const expected = await page.evaluate(() => window.__RZMPS_BENCHMARK_CASES__ ?? []);
    if (!expected.length || JSON.stringify(expected) !== JSON.stringify(results.map(result => result.name))
      || results.some(result => result.frames < 3)) throw new Error('Incomplete benchmark results');
    const browserVersion = await browser.version();
    const metadata = {
      browser: browserVersion,
      harnessVersion: 2,
      schemaVersion: 1,
      runtime: 'browser',
      selection,
      simulationClock,
      simulationDeltaTime: simulationClock === 'fixed' ? 1 / 60 : undefined,
      profile,
      suite: '',
      caseFilter: '',
      filters: {},
      viewport,
      durationMs,
      warmupMs,
      timeoutMs,
      measuredAt: new Date().toISOString(),
      mode: openBrowser ? 'visible browser' : 'headless browser',
      framePacing: pacingMode,
      hardware: {
        ...collectNodeHardware(),
        ...browserHardware,
      },
    };

    if (values.output) {
      await fs.mkdir(path.dirname(path.resolve(values.output)), { recursive: true });
      await fs.writeFile(values.output, `${JSON.stringify({ metadata, results }, null, 2)}\n`);
    }

    console.log('RZMPS browser benchmark');
    console.log(`Browser: ${metadata.browser}`);
    console.log(`Viewport: ${viewport.width}x${viewport.height}`);
    console.log(`Mode: ${openBrowser ? 'visible browser' : 'headless browser'}`);
    console.log(`Frame pacing: ${pacingMode}`);
    console.log(`OS: ${metadata.hardware.os}`);
    console.log(`CPU: ${metadata.hardware.cpu} (${metadata.hardware.logicalCores} logical cores)`);
    console.log(`Memory: ${formatNumber(metadata.hardware.totalMemoryGB, 1)}GB system, ${metadata.hardware.deviceMemoryGB ?? 'n/a'}GB browser hint`);
    console.log(`GPU/WebGL: ${metadata.hardware.webglRenderer} (${metadata.hardware.webglVendor})`);
    console.log(`Device pixel ratio: ${metadata.hardware.devicePixelRatio}`);
    console.log(`Duration: ${(durationMs / 1000).toFixed(1)}s measured per case after ${(warmupMs / 1000).toFixed(1)}s warmup`);
    console.log('Metric notes: FPS and frame time include the real browser render loop; update ms is the measured ParticleSystem.update() slice.');

    results.forEach((result) => {
      console.log([
        result.name,
        `${result.particles.toLocaleString()} particles`,
        `${result.minSimulatedParticles.toLocaleString()}-${result.maxSimulatedParticles.toLocaleString()} simulated`,
        `cap ${result.maxParticlesLimit.toLocaleString()}`,
        `update LOD ${result.updateLODEnabled ? 'on' : 'off'}`,
        `count LOD ${result.countLODEnabled ? 'on' : 'off'}`,
        `${result.frames.toLocaleString()} rendered frames`,
        `avg ${formatNumber(result.avgFps)} fps`,
        `1% low ${formatNumber(result.onePercentLowFps)} fps`,
        `avg frame ${formatNumber(result.avgFrameMs, 2)}ms`,
        `p99 frame ${formatNumber(result.p99FrameMs, 2)}ms`,
        `max frame ${formatNumber(result.maxFrameMs, 2)}ms`,
        `avg update ${formatNumber(result.avgUpdateMs, 2)}ms`,
        `p95 update ${formatNumber(result.p95UpdateMs, 2)}ms`,
        `max heap ${result.maxHeapMB > 0 ? `${formatNumber(result.maxHeapMB, 1)}MB` : 'n/a'}`,
      ].join(' | '));
    });

    console.log('RZMPS_BENCHMARK_JSON_START');
    console.log(JSON.stringify({ metadata, results }, null, 2));
    console.log('RZMPS_BENCHMARK_JSON_END');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
}

runBenchmark().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
