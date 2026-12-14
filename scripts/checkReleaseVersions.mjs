import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';

// Use npm's workspace resolver before npm ci makes the local workspace utilities available.
const manifests = JSON.parse(execFileSync('npm',
  ['pkg', 'get', 'name', 'version', 'private', '--workspace', './packages', '--json'], { encoding: 'utf8' }));
const pending = [];

for (const { name, version, private: isPrivate } of Object.values(manifests)) {
  if (isPrivate) continue;
  const spec = `${name}@${version}`;
  const result = spawnSync('npm', ['view', spec, 'version', '--json'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status === 0 && JSON.parse(result.stdout) === version) continue;
  if (result.status !== 0 && JSON.parse(result.stdout || '{}').error?.code === 'E404') {
    pending.push(spec);
    continue;
  }
  throw new Error(`Cannot verify ${spec} on npm: ${result.stderr || result.stdout}`);
}

console.log(pending.length ? `Pending releases: ${pending.join(', ')}` : 'No bumped package versions found to stage.');
fs.appendFileSync(process.env.GITHUB_OUTPUT, `pending=${JSON.stringify(pending)}\n`);
