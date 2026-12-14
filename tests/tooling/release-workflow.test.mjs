import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parse } from 'yaml';

test('publishing uses runner-local version synchronization without writing to the protected release branch', () => {
  const workflow = parse(fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['release']);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(workflow.permissions['id-token'], 'write');

  const steps = workflow.jobs.publish.steps;
  const syncIndex = steps.findIndex(step => step.name === 'Sync demo package versions for this build');
  const installIndex = steps.findIndex(step => step.run === 'npm ci');
  assert.ok(syncIndex >= 0 && syncIndex < installIndex);
  assert.match(steps[syncIndex].run, /npm install --package-lock-only --ignore-scripts/);
  assert.doesNotMatch(steps.map(step => step.run ?? '').join('\n'), /git\s+(?:add|commit|push)\b/);
  assert.ok(steps.some(step => step.run?.includes('npm stage publish --access public')));
});


test('release installs the declared npm version rather than an unbounded latest major', () => {
  const workflow = parse(fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.match(manifest.packageManager, /^npm@\d+\.\d+\.\d+$/);
  const steps = workflow.jobs.publish.steps;
  const npmIndex = steps.findIndex(step => step.name === 'Use project npm version');
  assert.ok(npmIndex >= 0 && npmIndex < steps.findIndex(step => step.run === 'npm ci'));
  assert.equal(steps[npmIndex].run,
    'npm install --global "$(node --print \'require("./package.json").packageManager\')"');
  assert.doesNotMatch(steps.map(step => step.run ?? '').join('\n'), /npm@latest/);
});

test('release gates all installation, build, test and staging steps on unpublished versions', () => {
  const { jobs } = parse(fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const steps = jobs.publish.steps;
  const check = steps.findIndex(step => step.id === 'versions');
  assert.equal(steps[check].run, 'node scripts/checkReleaseVersions.mjs');
  assert.ok(check < steps.findIndex(step => step.run?.includes('npm install')));
  for (const step of steps.slice(check + 1).filter(step => step.run)) {
    assert.equal(step.if, "steps.versions.outputs.pending != '[]'", step.name);
  }
});

test('release checks exact public workspace versions before installation and rejects registry errors', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-check-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/*'] }));
  for (const name of ['demo', 'private']) {
    const dir = path.join(cwd, 'packages', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: '@fixture/' + name, version: '1.0.0', private: name === 'private',
    }));
  }

  let status = 200;
  let version = '1.0.0';
  const registry = createServer((req, res) => {
    const name = decodeURIComponent(req.url.slice(1));
    res.writeHead(name === '@fixture/demo' ? status : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ name, versions: { [version]: { name, version } }, 'dist-tags': { latest: version } }));
  });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  t.after(() => registry.close());
  const output = path.join(cwd, 'output');
  const script = fileURLToPath(new URL('../../scripts/checkReleaseVersions.mjs', import.meta.url));
  const check = async () => {
    fs.writeFileSync(output, '');
    await promisify(execFile)(process.execPath, [script], { cwd, env: {
      ...process.env, GITHUB_OUTPUT: output, npm_config_cache: path.join(cwd, 'cache'),
      npm_config_registry: `http://127.0.0.1:${registry.address().port}/`, npm_config_fetch_retries: '0',
    } });
    return fs.readFileSync(output, 'utf8').trim();
  };
  assert.equal(await check(), 'pending=[]');
  version = '0.9.0';
  assert.equal(await check(), 'pending=["@fixture/demo@1.0.0"]');
  status = 404;
  assert.equal(await check(), 'pending=["@fixture/demo@1.0.0"]');
  status = 503;
  await assert.rejects(check, /Cannot verify/);
});
