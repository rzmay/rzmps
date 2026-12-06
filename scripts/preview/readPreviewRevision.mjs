import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
export const previewCompatibilityCheckpoint = '88dc4d98c64d0dc4c33a22cc1b2d91eb693a1c22';
export const previewCompatibilityRevisions = [
  '562e22024ff8bda32cb6dba64f3007988ce2ed9b',
  previewCompatibilityCheckpoint,
];
const cache = new Map();
const git = args => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });
const tree = revision =>
  new Map(
    git(['ls-tree', '-r', '-z', revision])
      .toString()
      .split('\0')
      .filter(Boolean)
      .map(line => {
        const [entry, file] = line.split('\t');
        return [file, entry.split(' ')[2]];
      }),
  );

/** Read a publication's inputs from Git; unchanged large assets stay streamed from the checkout. */
export function readPreviewRevision(revision) {
  if (cache.has(revision)) return cache.get(revision);
  if (!/^[a-f0-9]{40}$/i.test(revision)) throw new Error('Preview revisions must be full commit hashes');
  let files;
  try {
    files = tree(revision);
  } catch {
    // Shallow CI checkouts lack published commits; fetch just the one a manifest records.
    try {
      git(['fetch', '--no-tags', '--depth=1', 'origin', revision]);
      files = tree(revision);
    } catch {
      throw new Error(`Missing preview revision ${revision}. Run node scripts/preview/readPreviewRevision.mjs --fetch`);
    }
  }
  const head = tree('HEAD');
  const dirty = new Set(git(['diff', '--name-only', '-z', 'HEAD']).toString().split('\0'));
  const changed = [...files].filter(
    ([file, oid]) => head.get(file) !== oid || dirty.has(file) || !fs.existsSync(path.join(root, file)),
  );
  const ids = [...new Set(changed.map(([, oid]) => oid))];
  const blobs = new Map();
  if (ids.length) {
    const bytes = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input: ids.join('\n') + '\n',
      maxBuffer: 256 * 1024 * 1024,
    });
    let offset = 0;
    for (const id of ids) {
      const end = bytes.indexOf(10, offset),
        size = Number(bytes.subarray(offset, end).toString().split(' ')[2]);
      if (!Number.isSafeInteger(size)) throw new Error('Invalid compatibility Git object');
      offset = end + 1;
      blobs.set(id, bytes.subarray(offset, offset + size));
      offset += size + 1;
    }
  }
  const source = {
    files: [...files.keys()],
    read: file => blobs.get(files.get(file)) ?? fs.readFileSync(path.join(root, file)),
  };
  cache.set(revision, source);
  return source;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--fetch') throw new Error('Use --fetch to prepare the pinned preview compatibility inputs');
  execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', ...previewCompatibilityRevisions], {
    cwd: root,
    stdio: 'inherit',
    timeout: 120000,
  });
}
