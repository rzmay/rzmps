import { createHash } from 'node:crypto';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = id => /^[A-Za-z0-9_-]+$/.test(id);
const validHash = value => /^[a-f0-9]{64}$/.test(value ?? '');
export const manifestKey = id => {
  if (!validId(id)) throw new Error('Invalid preview ID');
  return `previews/${id}/manifest.json`;
};

/** Remote objects must stay inside their preset's immutable fingerprint directory. */
export function validatePublication(manifest, id) {
  if (
    manifest?.version !== 1 ||
    manifest.id !== id ||
    !validId(id) ||
    !validHash(manifest.inputHash) ||
    !['mp4', 'webm'].includes(manifest.format)
  )
    throw new Error(`Invalid preview manifest for ${id}`);
  const prefix = `previews/${id}/${manifest.inputHash}/`;
  for (const name of ['poster', 'video', 'metadata']) {
    const key = manifest.assets?.[name];
    if (
      typeof key !== 'string' ||
      !key.startsWith(prefix) ||
      !/^[\w.-]+$/.test(key.slice(prefix.length)) ||
      key.slice(prefix.length).includes('..')
    )
      throw new Error(`Invalid ${name} asset for ${id}`);
    if (!validHash(manifest.checksums?.[name])) throw new Error(`Missing ${name} checksum for ${id}`);
  }
  if (
    !Number.isSafeInteger(manifest.generation?.runId) ||
    manifest.generation.runId < 1 ||
    !Number.isSafeInteger(manifest.generation.runAttempt) ||
    manifest.generation.runAttempt < 1 ||
    !/^[a-f0-9]{40}$/i.test(manifest.generation.commit ?? '') ||
    !Number.isFinite(Date.parse(manifest.publishedAt))
  )
    throw new Error(`Invalid publication generation for ${id}`);
  return manifest;
}

export async function fetchPublishedPreview(base, id, fetcher = fetch) {
  const url = new URL(manifestKey(id), base.endsWith('/') ? base : base + '/');
  if (url.protocol !== 'https:') throw new Error('PREVIEW_MEDIA_BASE_URL must be an HTTPS URL');
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetcher(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Preview manifest HTTP ${response.status} for ${id}`);
      const body = await response.text();
      if (body.length > 256 * 1024) throw new Error(`Oversized preview manifest for ${id}`);
      try {
        return validatePublication(JSON.parse(body), id);
      } catch {
        return null;
      }
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

function newerOrEqual(current, generation) {
  return (
    current &&
    (current.generation.runId > generation.runId ||
      (current.generation.runId === generation.runId && current.generation.runAttempt >= generation.runAttempt))
  );
}

/** Publish immutable assets first, then atomically replace one small per-preset pointer. */
export async function publishPreview({
  store,
  id,
  inputHash,
  format,
  settings,
  generation,
  files,
  isCurrent = async () => true,
  now = () => new Date(),
}) {
  manifestKey(id);
  if (!validHash(inputHash)) throw new Error('Invalid preview fingerprint');
  if (
    !Number.isSafeInteger(generation?.runId) ||
    generation.runId < 1 ||
    !Number.isSafeInteger(generation.runAttempt) ||
    generation.runAttempt < 1 ||
    !/^[a-f0-9]{40}$/i.test(generation.commit ?? '') ||
    !['mp4', 'webm'].includes(format)
  )
    throw new Error('Invalid publication identity or format');
  const assets = {},
    checksums = {};
  for (const [name, extension, type] of [
    ['poster', 'png', 'image/png'],
    ['video', format, format === 'mp4' ? 'video/mp4' : 'video/webm'],
    ['metadata', 'json', 'application/json'],
  ]) {
    const bytes = files[name];
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error(`Missing generated ${name}`);
    const hash = digest(bytes);
    checksums[name] = hash;
    const filename = name === 'video' ? 'preview' : name;
    const version = `${generation.runId}-${generation.runAttempt}`;
    assets[name] = `previews/${id}/${inputHash}/${filename}-${version}-${hash}.${extension}`;
    if (!(await isCurrent())) return { status: 'superseded', id };
    try {
      await store.put(assets[name], bytes, {
        type,
        cacheControl: 'public, max-age=31536000, immutable',
        create: true,
        sha256: hash,
      });
    } catch (error) {
      if (error.code !== 'CONFLICT') throw error;
    }
    const uploaded = await store.head(assets[name]);
    if (!uploaded || uploaded.size !== bytes.length || uploaded.sha256 !== hash)
      throw new Error(`Upload verification failed for ${id}/${name}`);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await store.get(manifestKey(id));
    let current = null;
    if (previous) {
      try {
        current = validatePublication(JSON.parse(previous.body), id);
      } catch {
        /* A corrupt pointer cannot be served; replace it only after complete asset verification. */
      }
    }
    if (newerOrEqual(current, generation) || !(await isCurrent())) return { status: 'superseded', id };
    const manifest = {
      version: 1,
      id,
      inputHash,
      format,
      settings,
      assets,
      checksums,
      publishedAt: now().toISOString(),
      generation,
      previous: current ? { ...current, previous: null } : null,
    };
    validatePublication(manifest, id);
    try {
      await store.put(manifestKey(id), Buffer.from(JSON.stringify(manifest) + '\n'), {
        type: 'application/json',
        cacheControl: 'public, max-age=60, must-revalidate',
        ...(previous ? { etag: previous.etag } : { create: true }),
      });
      return { status: 'published', id, manifest };
    } catch (error) {
      if (error.code !== 'CONFLICT') throw error;
    }
  }
  throw new Error(`Concurrent publication did not settle for ${id}; retry this preset`);
}

/** Keep both successful generations plus a grace window for cached manifests and in-flight uploads. */
export async function cleanupPreview({ store, id, now = Date.now(), graceMs = 7 * 86400000 }) {
  const pointer = await store.get(manifestKey(id));
  const current = pointer ? validatePublication(JSON.parse(pointer.body), id) : null;
  const keep = new Set([manifestKey(id), ...Object.values(current?.assets ?? {})]);
  if (current?.previous) {
    validatePublication(current.previous, id);
    Object.values(current.previous.assets).forEach(key => keep.add(key));
  }
  const entries = await store.list(`previews/${id}/`);
  let deleted = 0;
  let bytes = entries.reduce((total, entry) => total + entry.size, 0);
  for (const entry of entries) {
    const old = Date.parse(entry.modified) < now - graceMs;
    // ETag recheck prevents cleanup from using a manifest that changed during the listing.
    if (!keep.has(entry.key) && old && /^previews\/[^/]+\/[a-f0-9]{64}\/[\w.-]+$/.test(entry.key)) {
      const latest = await store.get(manifestKey(id));
      if (latest?.etag !== pointer?.etag) break;
      try {
        await store.delete(entry.key, entry.etag);
        deleted++;
        bytes -= entry.size;
        continue;
      } catch (error) {
        if (error.code !== 'CONFLICT') throw error;
      }
    }
  }
  return { bytes, objects: entries.length - deleted, deleted };
}
