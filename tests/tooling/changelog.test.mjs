import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { discoverWorkspaces } from '../../scripts/workspaces.utils.mjs';
import { changelogPages } from '../../apps/docs/scripts/navigation.mjs';

const root = path.resolve(import.meta.dirname, '../..');

function assertReleaseEntry(source, version) {
  const entry = source.split(/^##[ \t]+/m).slice(1)
    .find(section => section.split(/\r?\n/, 1)[0].trim() === version);
  assert.ok(entry, `Missing changelog section: ## ${version}`);
  const content = entry.slice(entry.indexOf('\n') + 1).replace(/<!--[\s\S]*?-->/g, '').trim();
  assert.ok(content && content !== version, `Empty changelog section: ## ${version}`);
}

// Both unit CI and the release workflow discover these checks before packages can be staged.
const packages = (await discoverWorkspaces(root)).filter(pkg => pkg.location.startsWith('packages/') && !pkg.private);
for (const pkg of packages) {
  test(`${pkg.name}@${pkg.version} has release notes on its minor-version page`, () => {
    const minor = pkg.version.split('.').slice(0, 2).join('.');
    const file = path.join(root, 'apps/docs/changelog', `${minor}.md`);
    assert.ok(fs.existsSync(file), `Missing changelog page for ${pkg.name}@${pkg.version}: ${file}`);
    assert.ok(changelogPages.includes(minor), `Changelog ${minor} is missing from documentation navigation`);
    assertReleaseEntry(fs.readFileSync(file, 'utf8'), pkg.version);
  });
}

test('release entries require an exact version heading and nonempty patch notes', () => {
  const source = '# RZMPS 3.1\n\n## 3.1.1\n\nFixed an issue.\n\n## 3.1.0\n\nAdded a feature.\n';
  assertReleaseEntry(source, '3.1.0');
  assertReleaseEntry(source, '3.1.1');
  assert.throws(() => assertReleaseEntry(source, '3.1.2'), /Missing changelog section/);
  assert.throws(() => assertReleaseEntry('## 3.1.10\nDifferent version.\n', '3.1.1'), /Missing changelog section/);
  assert.throws(() => assertReleaseEntry('## 3.1.1\n\n## 3.1.0\nExisting notes.\n', '3.1.1'),
    /Empty changelog section/);
  assert.throws(() => assertReleaseEntry('## 3.1.1\n<!-- TODO -->\n', '3.1.1'), /Empty changelog section/);
});
