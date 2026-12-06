import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { PUPPETEER_REVISIONS } from 'puppeteer';
import { discoverExamples } from '../../apps/docs/scripts/examples.mjs';
import { previewDefaults } from '../../apps/docs/scripts/preview-settings.mjs';
import {
  previewInputs,
  previewDirectory,
  readPreviewManifest,
  checksum,
} from '../../apps/docs/scripts/preview-manifest.mjs';
import { generatePreviews } from '../../apps/docs/scripts/generate-previews.mjs';
import { inspectMedia, toolVersions } from './media.mjs';
import { createPreviewStore } from './createPreviewStore.mjs';
import {
  fetchPublishedPreview,
  publishPreview,
  cleanupPreview,
  manifestKey,
  validatePublication,
} from './publication.utils.mjs';
import { createPreviewPlanner } from './createPreviewPlanner.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const [task, ...args] = process.argv.slice(2);
// Local publication reads R2 credentials from the ignored root .env; Actions supplies them as secrets.
if (task === 'local' && (await fs.stat(path.join(root, '.env')).catch(() => null)))
  process.loadEnvFile(path.join(root, '.env'));
const { values } = parseArgs({
  args,
  options: {
    example: { type: 'string' },
    presets: { type: 'string', default: '' },
    force: { type: 'boolean', default: false },
    output: { type: 'string', default: 'tests/output/preview-publication' },
  },
});
const output = path.resolve(root, values.output);
await fs.mkdir(output, { recursive: true });
const examples = discoverExamples();
const started = Date.now();
const requiresMediaTools = ['plan', 'capture', 'validate', 'publish', 'local'].includes(task);
const tools = requiresMediaTools ? { ...toolVersions(), chrome: PUPPETEER_REVISIONS.chrome } : {};
const planner =
  task === 'plan' || task === 'local' ? createPreviewPlanner(examples, tools, { local: task === 'local' }) : null;
const expected =
  planner?.expected ??
  (requiresMediaTools ? previewInputs(examples, tools) : new Map(examples.map(example => [example.id, null])));
const selected = values.presets.trim() ? values.presets.trim().split(/[\s,]+/) : examples.map(entry => entry.id);
for (const id of [values.example, ...selected].filter(Boolean))
  if (!expected.has(id)) throw new Error(`Unknown preview preset: ${id}`);
const resultPath = path.join(output, `${values.example ?? 'plan'}.json`);
let store;

async function save(result) {
  const previous = await fs
    .readFile(resultPath, 'utf8')
    .then(JSON.parse)
    .catch(() => ({}));
  const next = { ...previous, ...result, updatedAt: new Date().toISOString() };
  await fs.writeFile(resultPath, JSON.stringify(next, null, 2) + '\n');
  console.log(JSON.stringify(result));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const text = String(result.reason ?? '')
      .replace(/[\r\n|<>`]/g, ' ')
      .slice(0, 500);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (!(await fs.stat(summary).catch(() => null))?.size)
      await fs.appendFile(
        summary,
        '## Preview publication\n\n| Preset | Status | Elapsed | Detail |\n| --- | --- | ---: | --- |\n',
      );
    await fs.appendFile(
      summary,
      `| ${values.example ?? 'plan'} | ${result.status} | ${(Date.now() - started) / 1000}s | ${text} |\n`,
    );
    for (const decision of result.decisions ?? [])
      await fs.appendFile(
        summary,
        `| ${decision.id} (${decision.backend}) | ${decision.action} | — | ${decision.reason} |\n`,
      );
    for (const id of result.decisions ? [] : (result.skipped ?? []))
      await fs.appendFile(summary, `| ${id} | skipped | — | current or unconfigured |\n`);
    for (const entry of result.decisions ? [] : (result.include ?? []))
      await fs.appendFile(summary, `| ${entry.id} | planned | — | stale or missing |\n`);
  }
}

async function validateLocal(id) {
  const entry = readPreviewManifest().examples[id];
  if (!entry || entry.inputHash !== expected.get(id) || entry.backend !== entry.actualBackend)
    throw new Error(`Missing or stale local preview for ${id}; run capture first`);
  for (const name of [`${id}.png`, `${id}.${entry.format}`]) {
    const bytes = await fs.readFile(path.join(previewDirectory, name));
    if (checksum(bytes) !== entry.files[name]) throw new Error(`Local preview checksum mismatch: ${name}`);
  }
  await inspectMedia(path.join(previewDirectory, `${id}.png`), entry, { image: true });
  await inspectMedia(path.join(previewDirectory, `${id}.${entry.format}`), entry);
  const metadata = JSON.parse(await fs.readFile(path.join(previewDirectory, `${id}.metadata.json`), 'utf8'));
  if (
    metadata.status !== 'complete' ||
    metadata.example !== id ||
    metadata.inputHash !== expected.get(id) ||
    metadata.captures?.length !== entry.frames
  )
    throw new Error(`Invalid capture metadata for ${id}`);
  return entry;
}

const git = (...command) => execFileSync('git', command, { cwd: root, encoding: 'utf8' }).trim();

/** Upload one validated local capture; Actions and the Mac share this path and its R2 ordering. */
async function publishCapture(id, generation) {
  const entry = await validateLocal(id);
  const files = {
    poster: await fs.readFile(path.join(previewDirectory, `${id}.png`)),
    video: await fs.readFile(path.join(previewDirectory, `${id}.${entry.format}`)),
    metadata: await fs.readFile(path.join(previewDirectory, `${id}.metadata.json`)),
  };
  const settings = { ...previewDefaults, ...examples.find(example => example.id === id).previewSettings };
  const result = await publishPreview({
    store,
    id,
    inputHash: entry.inputHash,
    format: entry.format,
    settings,
    generation,
    files,
    isCurrent: () => currentRelease(generation.commit),
  });
  return { status: result.status, id, inputHash: entry.inputHash };
}

async function currentRelease(commit) {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('Publication requires GITHUB_REPOSITORY');
  const response = await fetch(`https://api.github.com/repos/${repository}/git/ref/heads/release`, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
    },
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Cannot verify current release revision: HTTP ${response.status}`);
  return (await response.json()).object.sha === commit;
}

try {
  if (task === 'plan') {
    const base = process.env.PREVIEW_MEDIA_BASE_URL;
    if (!base || process.env.PREVIEW_PUBLISH_READY === 'false') {
      const plan = {
        include: [],
        status: 'unconfigured',
        skipped: selected,
        reason:
          'Configure PREVIEW_MEDIA_BASE_URL and the GitHub R2 variables/secrets before generating remote previews',
      };
      await save(plan);
      if (process.env.GITHUB_OUTPUT)
        await fs.appendFile(
          process.env.GITHUB_OUTPUT,
          `matrix=${JSON.stringify({ include: [] })}\ncount=0\nconfigured=false\n`,
        );
    } else {
      const include = [],
        skipped = [],
        decisions = [];
      for (const id of [...new Set(selected)]) {
        const remote = values.force ? null : await fetchPublishedPreview(base, id);
        const decision = planner.decide(
          examples.find(example => example.id === id),
          remote,
          values.force,
        );
        decisions.push(decision);
        if (decision.action === 'skip') skipped.push(id);
        else include.push({ id, inputHash: decision.inputHash, backend: decision.backend });
      }
      await save({ status: 'planned', include, skipped, decisions });
      if (process.env.GITHUB_OUTPUT)
        await fs.appendFile(
          process.env.GITHUB_OUTPUT,
          `matrix=${JSON.stringify({ include })}\ncount=${include.length}\nconfigured=true\n`,
        );
    }
  } else if (task === 'local') {
    // Native GPU capture on a developer machine covers presets Actions could not publish.
    if (git('status', '--porcelain')) throw new Error('Commit or stash local changes; publications must match release');
    const commit = git('rev-parse', 'HEAD');
    if (!(await currentRelease(commit)))
      throw new Error('Check out the current origin/release commit before publishing');
    const base = process.env.PREVIEW_MEDIA_BASE_URL;
    if (!base) throw new Error('Set PREVIEW_MEDIA_BASE_URL in .env');
    store = createPreviewStore();
    execFileSync('npm', ['run', 'scripts', 'build:packages'], { cwd: root, stdio: 'inherit' });
    const results = [];
    for (const id of [...new Set(selected)]) {
      const example = examples.find(entry => entry.id === id);
      const decision = planner.decide(
        example,
        values.force ? null : await fetchPublishedPreview(base, id),
        values.force,
      );
      if (decision.action === 'skip') {
        results.push({ id, status: 'skipped', reason: decision.reason });
        continue;
      }
      try {
        await generatePreviews({ ids: [id], force: true, skipBuild: true });
        // Order after the current publication; any later Actions run (a larger run ID) supersedes this one.
        const current = await store.get(manifestKey(id));
        let previous = null;
        try {
          previous = current ? validatePublication(JSON.parse(current.body), id).generation : null;
        } catch {
          /* A corrupt pointer is replaced after complete asset verification, as in Actions. */
        }
        const generation = {
          commit,
          runId: previous?.runId ?? 1,
          runAttempt: (previous?.runAttempt ?? 0) + 1,
          local: true,
        };
        results.push(await publishCapture(id, generation));
      } catch (error) {
        results.push({ id, status: 'failed', reason: error.message });
      }
      console.log(JSON.stringify(results.at(-1)));
    }
    console.table(results);
    await save({ status: results.some(entry => entry.status === 'failed') ? 'failed' : 'complete', results });
    if (results.some(entry => entry.status === 'failed')) process.exitCode = 1;
  } else if (task === 'check-store') {
    store = createPreviewStore();
    await store.list('previews/');
    await save({ status: 'storage-ready' });
  } else if (task === 'maintenance') {
    store = createPreviewStore();
    const entries = await store.list('previews/');
    const ids = new Set([
      ...examples.map(entry => entry.id),
      ...entries.flatMap(entry => entry.key.match(/^previews\/([A-Za-z0-9_-]+)\/manifest\.json$/)?.[1] ?? []),
    ]);
    for (const id of ids) await cleanupPreview({ store, id });
    const retained = await store.list('previews/');
    const bytes = retained.reduce((total, entry) => total + entry.size, 0);
    const limit = Number(process.env.R2_STORAGE_WARN_BYTES ?? 8000000000);
    if (!Number.isFinite(limit) || limit <= 0) throw new Error('R2_STORAGE_WARN_BYTES must be positive');
    if (bytes > limit) console.warn('::warning::Preview storage is approaching the configured free-tier budget');
    await save({
      status: 'storage-reviewed',
      bytes,
      objects: retained.length,
      reason: `${(bytes / 1e9).toFixed(2)} GB stored; grace-period assets and two successful versions retained`,
    });
  } else {
    const id = values.example;
    if (!id) throw new Error(`${task} requires --example`);
    if (process.env.EXPECTED_PREVIEW_HASH && process.env.EXPECTED_PREVIEW_HASH !== expected.get(id))
      throw new Error('Worker fingerprint differs from the plan; use the same revision and tool versions');
    if (task === 'capture') {
      await generatePreviews({ ids: [id], force: values.force, skipBuild: true });
      await save({
        status: 'generated',
        id,
        inputHash: expected.get(id),
        captureSeconds: (Date.now() - started) / 1000,
      });
    } else if (task === 'validate') {
      await validateLocal(id);
      await save({ status: 'validated', id });
    } else if (task === 'publish') {
      const generation = {
        commit: git('rev-parse', 'HEAD'),
        runId: Number(process.env.GITHUB_RUN_ID),
        runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT),
      };
      if (!Number.isSafeInteger(generation.runId) || !Number.isSafeInteger(generation.runAttempt))
        throw new Error('Publication requires GitHub workflow run identity; use workflow_dispatch');
      store = createPreviewStore();
      await save(await publishCapture(id, generation));
    } else if (task === 'cleanup') {
      store = createPreviewStore();
      const usage = await cleanupPreview({ store, id });
      await save({ status: 'cleaned', id, ...usage });
    } else throw new Error('Choose plan, capture, validate, publish, cleanup, check-store or maintenance');
  }
} catch (error) {
  await save({ status: 'failed', reason: error.message });
  process.exitCode = 1;
} finally {
  store?.close();
}
