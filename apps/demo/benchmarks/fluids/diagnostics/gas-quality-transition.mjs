import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../../../../../scripts/browser/launch.utils.mjs';
import { openFixture } from '../../../tests/fluids/openFixture.mjs';

const cache = await fs.mkdtemp(path.join(tmpdir(), 'rzmps-quality-profile-'));
const server = await createServer({ root: path.resolve('apps/demo'), cacheDir: path.join(cache, 'vite'),
  optimizeDeps: { entries: ['benchmarks/fluids/diagnostics/gas-quality-transition.html'] },
  server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  await server.watcher.close();
  browser = await puppeteer.launch(browserLaunchOptions('diagnostic', { protocolTimeout: 90000 }));
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluateOnNewDocument(() => {
    let seed = 173;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  });
  await openFixture(page, `http://127.0.0.1:${server.httpServer.address().port}`
    + '/benchmarks/fluids/diagnostics/gas-quality-transition.html', errors,
  { timeout: 60000 });
  const startupErrors = errors.splice(0);
  if (startupErrors.some(message => !message.includes('504 (Outdated Optimize Dep)'))) {
    throw new Error(startupErrors.join('\n'));
  }
  const result = await page.evaluate(() => window.runQualityTransition());
  await fs.writeFile(process.argv[2] ?? '/tmp/gas-quality-transition.json',
    JSON.stringify({ ...result, startupErrors, errors }, null, 2));
  console.log(JSON.stringify({ results: result.results.map(row => ({ from: row.from, to: row.to,
    preparationWallMs: row.preparationWallMs, adoptionCPUms: row.adoptionCPUms,
    commitFencedWallMs: row.commitFencedWallMs, gpu: row.gpu.allStageGPUms,
    stages: row.records.stages, preparedPipelines: row.boundary.pipelines,
    latePipelines: row.records.pipelines.length - row.boundary.pipelines,
    residentCapacity: row.residentCapacity, particles: row.particles })),
    diagnosticDifference: result.diagnosticDifference, startupErrors, errors }, null, 2));
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser?.close();
  await server.close();
  await fs.rm(cache, { recursive: true, force: true });
}
