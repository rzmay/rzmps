import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewMediaResolver, previewMediaTTL } from '../utils/previewMedia.js';

const base = 'https://media.example.test/bucket';
const hash = 'a'.repeat(64);
const manifest = (content = 'b', format = 'mp4') => ({
  version: 1, id: 'fire', inputHash: hash, format,
  assets: {
    poster: `previews/fire/${hash}/poster-${content}.png`,
    video: `previews/fire/${hash}/preview-${content}.${format}`,
  },
  settings: { width: 640, height: 360, fps: 30 },
});

test('preview requests deduplicate, expire and retain the previous publication on failed refresh', async () => {
  let calls = 0, time = 1, published = manifest(), fail = false;
  const resolve = createPreviewMediaResolver({
    now: () => time,
    fetcher: async (url, options) => {
      calls++;
      assert.equal(url, `${base}/previews/fire/manifest.json`);
      assert.equal(options.cache, 'no-cache');
      if (fail) throw new Error('offline');
      return Response.json(published);
    },
  });
  const [first, duplicate] = await Promise.all([resolve('fire', base), resolve('fire', base + '/')]);
  assert.equal(calls, 1);
  assert.equal(first, duplicate);
  assert.equal(first.video, `${base}/${published.assets.video}`);
  assert.equal(first.width, 640);
  assert.equal(await resolve('fire', base), first);
  time += previewMediaTTL;
  fail = true;
  assert.equal(await resolve('fire', base), first);
  assert.equal(await resolve('fire', base), first);
  assert.equal(calls, 2, 'failures are cached briefly too');
  time += previewMediaTTL;
  fail = false;
  published = { ...manifest('c', 'webm'), previous: manifest() };
  const latest = await resolve('fire', base);
  assert.ok(latest.video.endsWith('preview-c.webm'));
  assert.equal(latest.previous.video, first.video);
});

test('unconfigured bases, unsafe protocols and invalid IDs never fetch', async () => {
  const resolve = createPreviewMediaResolver({ fetcher: () => { throw new Error('must not fetch'); } });
  for (const value of ['', undefined, 'javascript:alert(1)', 'data:application/json,{}',
    '//media.test', 'https://user:secret@media.test', 'https://media.test/?token=secret'])
    assert.equal(await resolve('fire', value), null);
  for (const id of ['../fire', 'fire/acid', '%2e%2e', '', null]) assert.equal(await resolve(id, base), null);
});

test('manifest validation rejects mismatched IDs, versions, fingerprints and unsafe asset paths', async () => {
  const valid = manifest();
  const invalid = [
    { ...valid, id: 'acid' }, { ...valid, version: 2 }, { ...valid, inputHash: 'bad' },
    { ...valid, format: 'gif' }, { ...valid, assets: { poster: valid.assets.poster } },
  ];
  for (const video of ['https://evil.test/video.mp4', '//evil.test/preview-b.mp4',
    `previews/acid/${hash}/preview-b.mp4`, `previews/fire/${hash}/../preview-b.mp4`,
    `previews/fire/${hash}/preview-%2e.mp4`, `previews/fire/${hash}/preview-b.mp4?token=x`,
    `previews/fire/${hash}/preview-b.webm`, `previews/fire/${hash}/preview-b.mp4#x`])
    invalid.push({ ...valid, assets: { ...valid.assets, video } });
  for (const value of invalid) {
    const resolve = createPreviewMediaResolver({ fetcher: async () => Response.json(value) });
    assert.equal(await resolve('fire', base), null, JSON.stringify(value));
  }
});

test('missing, malformed and non-OK manifests return a placeholder and can recover after TTL', async () => {
  for (const response of [new Response('', { status: 404 }), new Response('{')]) {
    let time = 1, result = response;
    const resolve = createPreviewMediaResolver({ now: () => time, fetcher: async () => result });
    assert.equal(await resolve('fire', base), null);
    time += previewMediaTTL;
    result = Response.json({ ...manifest(), previous: { id: 'unsafe' } });
    const recovered = await resolve('fire', base);
    assert.ok(recovered.poster.endsWith('poster-b.png'));
    assert.equal(recovered.previous, null);
  }
});

test('different public bases have independent caches and metadata is optional for browsers', async () => {
  let calls = 0;
  const resolve = createPreviewMediaResolver({ fetcher: async () => { calls++; return Response.json(manifest()); } });
  await resolve('fire', base);
  await resolve('fire', 'http://localhost:3000');
  assert.equal(calls, 2);
});

test('run and attempt scoped filenames resolve without requiring checksums or generation metadata', async () => {
  const published = manifest(`123-1-${'b'.repeat(64)}`);
  const resolve = createPreviewMediaResolver({ fetcher: async () => Response.json(published) });
  const media = await resolve('fire', base);
  assert.equal(media?.poster, `${base}/${published.assets.poster}`);
  assert.equal(media?.video, `${base}/${published.assets.video}`);
});
