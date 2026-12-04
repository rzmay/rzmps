import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewMediaResolver } from '../../examples/utils/previewMedia.js';
import { createPreviewStore } from '../../scripts/preview/createPreviewStore.mjs';
import {
  publishPreview,
  validatePublication,
  fetchPublishedPreview,
  cleanupPreview,
  manifestKey,
} from '../../scripts/preview/publication.utils.mjs';

const hash = 'a'.repeat(64);
const day = 86400000;
function fixture() {
  const objects = new Map(),
    operations = [];
  let revision = 0,
    time = Date.parse('2026-11-01T00:00:00Z');
  const conflict = () => {
    const error = new Error('Conflict');
    error.code = 'CONFLICT';
    throw error;
  };
  const store = {
    objects,
    operations,
    async get(key) {
      const value = objects.get(key);
      return value ? { body: value.body, etag: value.etag } : null;
    },
    async head(key) {
      const value = objects.get(key);
      operations.push(['head', key]);
      return value ? { size: value.body.length, sha256: value.sha256, etag: value.etag } : null;
    },
    async put(key, body, options = {}) {
      const current = objects.get(key);
      if ((options.create && current) || (options.etag && options.etag !== current?.etag)) conflict();
      operations.push(['put', key]);
      objects.set(key, { body, ...options, etag: String(++revision), modified: new Date(time).toISOString() });
    },
    async list(prefix) {
      return [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, size: value.body.length, etag: value.etag, modified: value.modified }));
    },
    async delete(key, etag) {
      if (objects.get(key)?.etag !== etag) conflict();
      objects.delete(key);
    },
  };
  const publish = (runId, options = {}) =>
    publishPreview({
      store,
      id: 'acid',
      inputHash: hash,
      format: 'mp4',
      generation: { runId, runAttempt: 1, commit: 'b'.repeat(40) },
      settings: { width: 1920, height: 1080, fps: 60 },
      files: {
        poster: Buffer.from(`poster-${runId}`),
        video: Buffer.from(`video-${runId}`),
        metadata: Buffer.from('{}'),
      },
      now: () => new Date(time),
      ...options,
    });
  return {
    store,
    publish,
    now: () => time,
    advance: days => {
      time += days * day;
    },
  };
}
const pointer = async store => JSON.parse((await store.get(manifestKey('acid'))).body);

test('publication verifies immutable assets before replacing a per-preset manifest', async () => {
  const { store, publish } = fixture();
  const result = await publish(1);
  assert.equal(result.status, 'published');
  const manifest = await pointer(store);
  validatePublication(manifest, 'acid');
  assert.equal(manifest.previous, null);
  const resolve = createPreviewMediaResolver({ fetcher: async () => new Response(JSON.stringify(manifest)) });
  assert.equal(
    (await resolve('acid', 'https://media.example/')).video,
    new URL(manifest.assets.video, 'https://media.example/').href,
  );
  assert.equal(store.operations.at(-1)[1], manifestKey('acid'));
  for (const key of Object.values(manifest.assets)) {
    assert.match(key, new RegExp(`^previews/acid/${hash}/`));
    assert.match(store.objects.get(key).cacheControl, /immutable/);
    assert.ok(store.operations.some(([kind, target]) => kind === 'head' && target === key));
  }
  assert.equal(store.objects.get(manifestKey('acid')).cacheControl, 'public, max-age=60, must-revalidate');
});

test('failed upload or verification leaves the published manifest untouched', async () => {
  for (const failure of ['upload', 'head']) {
    const { store, publish } = fixture();
    await publish(1);
    const previous = (await store.get(manifestKey('acid'))).body;
    if (failure === 'upload') {
      const put = store.put;
      store.put = async (key, ...args) => {
        if (key.includes('/preview-2-')) throw new Error('Network failure');
        return put(key, ...args);
      };
    } else {
      const head = store.head;
      store.head = async key => (key.includes('/preview-2-') ? { size: 0 } : head(key));
    }
    await assert.rejects(publish(2));
    assert.deepEqual((await store.get(manifestKey('acid'))).body, previous);
  }
});

test('older or obsolete runs cannot overwrite a newer successful preview', async () => {
  const { store, publish } = fixture();
  await publish(3);
  assert.equal((await publish(2)).status, 'superseded');
  const before = store.objects.size;
  assert.equal((await publish(4, { isCurrent: async () => false })).status, 'superseded');
  assert.equal(store.objects.size, before);
  assert.equal((await pointer(store)).generation.runId, 3);
});

test('manifest compare-and-swap rejects a writer that races a newer generation', async () => {
  const { store, publish } = fixture();
  const put = store.put;
  let raced = false;
  store.put = async (key, body, options) => {
    if (key === manifestKey('acid') && !raced) {
      raced = true;
      await publish(2);
    }
    return put(key, body, options);
  };
  assert.equal((await publish(1)).status, 'superseded');
  assert.equal((await pointer(store)).generation.runId, 2);
});

test('forced same-fingerprint generations never mutate assets referenced by cached manifests', async () => {
  const { store, publish } = fixture();
  await publish(1);
  const first = await pointer(store);
  const saved = await store.get(first.assets.poster);
  await publish(2);
  const second = await pointer(store);
  assert.notEqual(first.assets.poster, second.assets.poster);
  assert.deepEqual((await store.get(first.assets.poster)).body, saved.body);
  assert.deepEqual(second.previous.assets, first.assets);
});

test('cleanup retains current, previous and young orphan objects, deleting only expired obsolete media', async () => {
  const { store, publish, advance, now } = fixture();
  await publish(1);
  const first = await pointer(store);
  advance(1);
  await publish(2);
  advance(1);
  await publish(3);
  const current = await pointer(store);
  advance(7);
  const orphan = `previews/acid/${hash}/orphan.png`;
  await store.put(orphan, Buffer.from('recent'));
  advance(1);
  const report = await cleanupPreview({ store, id: 'acid', now: now() });
  assert.equal(report.deleted, 3);
  for (const key of Object.values(first.assets)) assert.equal(await store.get(key), null);
  for (const key of [...Object.values(current.assets), ...Object.values(current.previous.assets), orphan])
    assert.ok(await store.get(key));
  assert.equal(
    report.bytes,
    (await store.list('previews/acid/')).reduce((total, item) => total + item.size, 0),
  );
});

test('cleanup stops when the manifest changes during its listing', async () => {
  const { store, publish, advance, now } = fixture();
  await publish(1);
  await publish(2);
  await publish(3);
  advance(10);
  const list = store.list;
  store.list = async prefix => {
    const entries = await list(prefix);
    await publish(4);
    return entries;
  };
  const report = await cleanupPreview({ store, id: 'acid', now: now() });
  assert.equal(report.deleted, 0);
  assert.equal((await pointer(store)).generation.runId, 4);
});

test('remote planning treats missing/invalid previews as stale and bounds transient retries', async () => {
  const { store, publish } = fixture();
  await publish(1);
  const valid = await pointer(store);
  assert.equal(
    (await fetchPublishedPreview('https://media.example/', 'acid', async () => new Response(JSON.stringify(valid))))
      .inputHash,
    hash,
  );
  assert.equal(
    await fetchPublishedPreview('https://media.example/', 'acid', async () => new Response('', { status: 404 })),
    null,
  );
  assert.equal(await fetchPublishedPreview('https://media.example/', 'acid', async () => new Response('{}')), null);
  let attempts = 0;
  await assert.rejects(
    fetchPublishedPreview('https://media.example/', 'acid', async () => {
      attempts++;
      return new Response('', { status: 503 });
    }),
    /HTTP 503/,
  );
  assert.equal(attempts, 3);
  valid.assets.video = `previews/acid/${hash}/../escape.mp4`;
  assert.throws(() => validatePublication(valid, 'acid'), /asset/);
  assert.throws(
    () => createPreviewStore({ R2_SECRET_ACCESS_KEY: 'never-print-this-value' }),
    error => !error.message.includes('never-print-this-value') && /Configure R2/.test(error.message),
  );
});

test('cleanup removes abandoned first-upload assets after grace without requiring a published pointer', async () => {
  const { store, publish, advance, now } = fixture();
  const head = store.head;
  store.head = async key => (key.includes('/preview-1-') ? { size: 0 } : head(key));
  await assert.rejects(publish(1), /verification/);
  assert.equal(await store.get(manifestKey('acid')), null);
  assert.ok(store.objects.size > 0);
  assert.equal((await cleanupPreview({ store, id: 'acid', now: now() })).deleted, 0);
  advance(8);
  const result = await cleanupPreview({ store, id: 'acid', now: now() });
  assert.ok(result.deleted > 0);
  assert.equal(store.objects.size, 0);
});

test('verified publication repairs an invalid pointer without retaining corrupt previous metadata', async () => {
  const { store, publish } = fixture();
  await store.put(manifestKey('acid'), Buffer.from('invalid JSON'));
  assert.equal((await publish(1)).status, 'published');
  assert.equal((await pointer(store)).previous, null);
});
