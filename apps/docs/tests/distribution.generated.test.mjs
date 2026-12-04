import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSkill } from '../scripts/skill-format.mjs';
import { resolveExample, discoverExamples, guideTemplate, validateGuide } from '../scripts/examples.mjs';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { generateSkill } from '../scripts/skill-source.mjs';
import { buildArtifacts } from '../scripts/artifacts.mjs';
import { checksum, previewIsCurrent } from '../scripts/preview-manifest.mjs';
import { load as loadPublicReferences } from '../scripts/public-references.mjs';

test('dependency duplicate-tag diagnostics respect declaration suppression without hiding project warnings', () => {
  const warnings = [];
  let suppressDeclarations = true;
  const app = {
    logger: { warn: (...args) => warnings.push(args) },
    options: { getValue: () => suppressDeclarations },
    converter: { on() {} },
  };
  loadPublicReferences(app);
  const message = file =>
    'At most one @remarks tag is expected in a comment, ' + `ignoring all but the first in comment at ${file}:14`;

  app.logger.warn(message('./node_modules/@types/three/PMREMGenerator.d.ts'));
  app.logger.warn(message('C:\\repo\\node_modules\\dependency\\index.d.mts'));
  assert.equal(warnings.length, 0);

  const sourceWarning = message('./packages/rzmps/src/core/Particle.ts');
  const declarationWarning = message('./packages/rzmps/src/Particle.d.ts');
  app.logger.warn(sourceWarning, 'context');
  app.logger.warn(declarationWarning);
  app.logger.warn('An unrelated dependency warning at ./node_modules/dependency/index.d.ts:14');
  assert.deepEqual(warnings, [
    [sourceWarning, 'context'],
    [declarationWarning],
    ['An unrelated dependency warning at ./node_modules/dependency/index.d.ts:14'],
  ]);

  suppressDeclarations = false;
  app.logger.warn(message('./node_modules/dependency/index.d.ts'));
  assert.equal(warnings.length, 4);
});

test('canonical documentation controls skill metadata, workflow, and portable reference links', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  const source = fs.readFileSync(path.join(root, 'apps/docs/guides/ai-coding-assistants.md'), 'utf8');
  const original = generateSkill(source);
  const changed = generateSkill(
    source
      .replace('Inspect the installed package version', 'Inspect the exact installed package version')
      .replace('description: Build and debug', 'description: Configure and debug'),
  );
  assert.notEqual(changed, original);
  assert.match(changed, /description: Configure and debug/);
  assert.match(changed, /Inspect the exact installed package version/);
  assert.match(changed, /\]\(references\/getting-started\.md\)/);
  assert.doesNotMatch(changed, /\]\(\.\.\/api\//);
  assert.throws(
    () => generateSkill(source.replace('<!-- skill:instructions:end -->', '')),
    /Missing canonical skill region/,
  );
});
test('rebuildable artifacts are ignored; published skill and authored guides stay tracked', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  const artifacts = buildArtifacts.map(file => (file.endsWith('/') ? file + 'index.md' : file));
  const retained = [
    'examples/index.js',
    'examples/scenes/index.js',
    '.agents/skills/rzmps/SKILL.md',
    '.agents/skills/rzmps/references/api.md',
    'apps/docs/guides/concepts.md',
    'apps/docs/examples/fire.md',
    'packages/rzmps/AGENTS.md',
    'packages/rzmps/src/core/tags/selectByTags.ts',
    'README.md',
  ];
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], {
    cwd: root,
    input: [...artifacts, ...retained].join('\n') + '\n',
    encoding: 'utf8',
  })
    .trim()
    .split('\n');
  assert.deepEqual(ignored.sort(), artifacts.sort());
});
test('website discovers the canonical GitHub skill without a hosted duplicate', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  const discovery = fs.readFileSync(path.join(root, 'apps/docs/public/llms.txt'), 'utf8');
  assert.match(discovery, /npx skills add rzmay\/rzmps --skill rzmps/);
  assert.ok(discovery.includes('https://github.com/rzmay/rzmps/tree/HEAD/.agents/skills/rzmps'));
  assert.match(discovery, /user authorization/);
  assert.match(discovery, /## Optional[\s\S]+llms-full\.txt/);
  assert.doesNotMatch(discovery, /\/agent-skill\//);
  assert.equal(fs.existsSync(path.join(root, 'apps/docs/public/agent-skill')), false);
});
test('example credit is resolved from the canonical factory author', () => {
  const example = discoverExamples().find(e => e.id === 'fire');
  const rendered = resolveExample('<ExampleAttribution />\n<ExamplePreview />', example);
  assert.match(rendered, /Preset by <a href="https:\/\/github.com\/rzmay" rel="author">rzmay<\/a>/);
  assert.match(rendered, /<ExampleVideo id="fire"/);
  assert.doesNotMatch(rendered, /\/previews\//);
});
test('example guides require generated preview and attribution components', () => {
  const example = discoverExamples().find(e => e.id === 'fire');
  const template = guideTemplate(example);
  for (const component of ['ExamplePreview', 'ExampleAttribution']) {
    assert.throws(
      () => validateGuide(template.replace(`<${component} />`, ''), example, false),
      new RegExp(`missing ${component}`),
    );
  }
});
test('skill format validates YAML and rejects broken references', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rzmps-skill-format-'));
  const file = path.join(directory, 'SKILL.md');
  const description = 'Three.js particle systems and VFX using emitters, modules, renderers, WebGL and WebGPU.';
  try {
    fs.writeFileSync(
      file,
      `---\nname: rzmps\ndescription: ${description}\n---\n\n[Reference](references/missing.md)\n`,
    );
    assert.throws(() => validateSkill(file), /invalid skill reference/);
    fs.mkdirSync(path.join(directory, 'references'));
    fs.writeFileSync(path.join(directory, 'references/missing.md'), '# Valid reference\n');
    assert.equal(validateSkill(file).name, 'rzmps');
    fs.writeFileSync(file, '---\nname: [invalid\n---\n');
    assert.throws(() => validateSkill(file), /invalid YAML/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('preview cache validation requires current inputs, actual backend, poster and video checksums', () => {
  const image = Buffer.from('preview image'), video = Buffer.from('video');
  const entry = { inputHash: 'current-source', backend:'webgpu', actualBackend:'webgpu', format:'mp4',
    files: {'example.png':checksum(image),'example.mp4':checksum(video)} };
  const files = {'example.png':image,'example.mp4':video};
  assert.equal(previewIsCurrent(entry, 'current-source', files), true);
  assert.equal(previewIsCurrent(entry, 'edited-source', files), false);
  assert.equal(previewIsCurrent(entry, 'current-source', {...files,'example.png':Buffer.from('edited')}), false);
  assert.equal(previewIsCurrent(entry, 'current-source', {'example.png':image}), false);
  assert.equal(previewIsCurrent({...entry,actualBackend:'webgl'}, 'current-source',files), false);
  assert.equal(previewIsCurrent(undefined, 'current-source', files), false);
});

test('skill entry points use direct files; secondary references validate heading fragments', async () => {
  const { skillGuideReferences } = await import('../scripts/skill-source.mjs');
  const root = path.resolve(import.meta.dirname, '../../..');
  const source = fs.readFileSync(path.join(root, 'apps/docs/guides/ai-coding-assistants.md'), 'utf8');
  const skill = generateSkill(source);
  assert.match(skill, /\]\(references\/gpu-processing\.md\)/);
  assert.match(skill, /\]\(references\/installation\.md\)/);
  assert.doesNotMatch(skill, /\]\(references\/[^)]*#/);
  const references = skillGuideReferences(source, '# GPU processing\n');
  assert.ok(references.find(reference => reference.file === 'installation.md').content.startsWith('# Installation\n'));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rzmps-skill-links-'));
  try {
    fs.mkdirSync(path.join(directory, 'references'));
    for (const href of skill.matchAll(/\]\((references\/[^)]+)\)/g)) {
      fs.writeFileSync(path.join(directory, href[1]), '# Heading\n');
    }
    const file = path.join(directory, 'SKILL.md');
    fs.writeFileSync(file, skill);
    validateSkill(file);
    const reference = path.join(directory, 'references/concepts.md');
    fs.writeFileSync(reference, '# Heading\n\n[Valid](gpu-processing.md#heading)\n');
    validateSkill(file);
    fs.writeFileSync(reference, '[Broken](gpu-processing.md#missing)\n');
    assert.throws(() => validateSkill(file), /missing skill anchor/);
    fs.writeFileSync(reference, '# Heading\n');
    fs.writeFileSync(file, skill.replace('references/concepts.md', 'references/concepts.md#heading'));
    assert.throws(() => validateSkill(file), /direct reference file/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
