import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const workflow = parse(fs.readFileSync(new URL('../.github/workflows/benchmark.yml', import.meta.url), 'utf8'));
const benchmarkPaths = workflow.on.pull_request.paths;
const sitePaths = ['apps/docs/**', 'apps/demo/**', 'examples/**', '**/*.md', 'typedoc.json', '.agents/**'];
const files = fs.readFileSync(0, 'utf8').split('\0').filter(Boolean);
const siteOnly = files.length > 0 && files.every(file => {
  // GitHub applies path filters in order, so the last matching pattern decides.
  const match = benchmarkPaths.findLast(pattern => path.matchesGlob(file, pattern.replace(/^!/, '')));
  return (!match || match.startsWith('!')) && sitePaths.some(pattern => path.matchesGlob(file, pattern));
});
console.log(`TEST_SET=${siteOnly ? 'non-package' : 'default'}`);
