import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

test('artifact uploads use portable names rather than filesystem paths', () => {
  const directory = path.resolve(import.meta.dirname, '../../.github/workflows');
  for (const filename of fs.readdirSync(directory).filter(name => /\.ya?ml$/.test(name))) {
    const workflow = parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
    for (const [job, configuration] of Object.entries(workflow.jobs ?? {})) {
      for (const step of configuration.steps ?? []) {
        if (!step.uses?.startsWith('actions/upload-artifact@') || step.with?.name === undefined) continue;
        const name = step.with.name.replace(/\$\{\{[\s\S]*?\}\}/g, 'expression');
        assert.ok(name.trim(), `${filename}: ${job}: empty artifact name`);
        assert.doesNotMatch(name, /[":<>|*?\r\n\\/]/, `${filename}: ${job}: ${step.with.name}`);
      }
    }
  }
});
