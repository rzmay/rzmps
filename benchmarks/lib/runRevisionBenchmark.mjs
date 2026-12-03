import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BENCHMARK_PHASES = ['prepare', 'build', 'run'];

/** The root manifest is the stable discovery point across repository layout changes. */
export function readBenchmarkContract(checkout) {
  const manifest = JSON.parse(fs.readFileSync(path.join(checkout, 'package.json'), 'utf8'));
  const contract = manifest.rzmpsBenchmarks;
  if (contract?.version !== 1) {
    throw new Error(`${checkout}: missing or unsupported rzmpsBenchmarks contract. ` +
      'Backport the version-1 root manifest contract and benchmark scripts before comparing this revision.');
  }
  for (const key of ['site', 'results']) {
    if (typeof contract[key] !== 'string' || !contract[key] || path.isAbsolute(contract[key]))
      throw new Error(`${checkout}: rzmpsBenchmarks.${key} must be a repository-relative output path`);
  }
  for (const phase of BENCHMARK_PHASES) {
    if (typeof manifest.scripts?.[`benchmark:${phase}`] !== 'string')
      throw new Error(`${checkout}: missing benchmark:${phase} npm script`);
  }
  return contract;
}

/** Execute the revision's own entry point; never substitute a newer branch's benchmark page. */
export function runRevisionBenchmark(checkout, phase, args = [], execute = execFileSync) {
  const cwd = path.resolve(checkout);
  readBenchmarkContract(cwd);
  if (!BENCHMARK_PHASES.includes(phase)) throw new Error(`Unknown benchmark phase: ${phase}`);
  execute('npm', ['run', `benchmark:${phase}`, '--', ...args], { cwd, stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [phase, checkout, ...args] = process.argv.slice(2);
  if (!checkout) throw new Error('Usage: runRevisionBenchmark.mjs <prepare|build|run> <checkout> [arguments]');
  runRevisionBenchmark(checkout, phase, args);
}
