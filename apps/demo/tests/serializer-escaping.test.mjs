import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createServer } from 'vite';

test('exported data cannot terminate comments or change object-literal prototypes', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const server = await createServer({ root, configFile: path.join(root, 'vite.config.mjs'),
    server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  try {
    const { ParticleSystemSerializer } = await server.ssrLoadModule(
      '/src/gui/particle-system-gui/ParticleSystemSerializer.js');
    const THREE = await server.ssrLoadModule('three');
    const serializer = new ParticleSystemSerializer({});
    const label = '*/); throw new Error("injected"); /*';
    const texture = new THREE.Texture();
    texture.name = label;
    const audio = {};
    serializer.setAudioBufferSource(audio, undefined, label);

    for (const expression of [serializer.serializeTexture(texture), serializer.serializeAudioBuffers([audio])]) {
      assert.equal((expression.match(/\*\//g) ?? []).length, 1, 'only the generated comment may close');
      assert.equal(new Function(`return (${expression});`)(), undefined);
    }

    const data = JSON.parse('{"__proto__":{"polluted":true}}');
    data['quote"'] = '</script>\n';
    const expression = serializer.serializeResourceTree(data,
      value => value === null || typeof value !== 'object', value => serializer.serializeValue(value));
    const restored = new Function(`return (${expression});`)();
    assert.deepEqual(restored, data);
    assert.equal(Object.getPrototypeOf(restored), Object.prototype);
    assert.equal(Object.hasOwn(restored, '__proto__'), true);
    assert.equal(restored.polluted, undefined);

    const callback = value => value * 2;
    const functionExpression = serializer.serializeValue(callback);
    assert.equal(new Function(`return (${functionExpression});`)()(3), 6,
      'executable callback expressions must not be escaped as strings');
    texture.dispose();
  } finally {
    await server.close();
  }
});
