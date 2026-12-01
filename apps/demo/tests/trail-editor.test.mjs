import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createServer } from 'vite';

test('trail editor preserves string enums and updates live ribbon UVs and exported code', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const server = await createServer({ root, configFile: path.join(root, 'vite.config.mjs'),
    server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  try {
    const { TrailRenderer, TrailMode, TrailTextureMode, Particle, ParticleSystem } =
      await server.ssrLoadModule('@rzmps/rzmps');
    const THREE = await server.ssrLoadModule('three');
    const { RendererGUI } = await server.ssrLoadModule('/src/gui/particle-system-gui/RendererGUI.js');
    const { ParticleSystemSerializer } = await server.ssrLoadModule(
      '/src/gui/particle-system-gui/ParticleSystemSerializer.js');
    const texture = new THREE.Texture();
    const trail = new TrailRenderer({ texture, mode: TrailMode.Ribbon, ribbonCount: 1 });
    const system = new ParticleSystem({ emitters: [], renderers: [trail] });
    const camera = new THREE.PerspectiveCamera(); camera.position.z = 10;
    const particles = [0, 1, 4].map((x, i) => {
      const particle = new Particle({ position: new THREE.Vector3(x, 0, 0), lifetime: 10 });
      particle.startTime = i;
      return particle;
    });
    const controls = new Map();
    let rebuilds = 0;
    const folder = {
      addFolder() { return this; }, close() {},
      add(object, key) {
        let callback;
        const controller = {
          name() { return this; }, step() { return this; },
          onChange(handler) { callback = handler; return this; },
          setValue(value) { object[key] = value; callback?.(value); },
        };
        controls.set(key, controller);
        return controller;
      },
    };
    const editor = new RendererGUI({ rebuild() { rebuilds++; },
      valueEditor: { addDynamicValue() {} } });
    editor.buildTrailMaterialFolder = () => {};
    editor.buildTrailRenderer(folder, trail);
    try {
      for (const [mode, expected] of [
        [TrailTextureMode.Stretch, [0, 0.25, 1]],
        [TrailTextureMode.Tile, [0, 1, 4]],
        [TrailTextureMode.RepeatPerSegment, [0, 1, 2]],
        [TrailTextureMode.DistributePerSegment, [0, 0.5, 1]],
      ]) {
        controls.get('textureMode').setValue(mode);
        assert.equal(trail.textureMode, mode);
        trail.particles = particles;
        trail.rebuildGeometry(camera);
        const uv = trail.geometry.attributes.uv;
        assert.deepEqual([uv.getX(0), uv.getX(2), uv.getX(4)], expected);
        const code = new ParticleSystemSerializer({ system }).serializeParticleSystem();
        assert(code.includes(mode), 'export must retain the selected texture mode');
        assert(!code.includes('NaN'), 'editor must not corrupt enum state');
      }
      trail.textureStretch = TrailRenderer.TextureStretch.CapLength(0.4);
      const serializer = new ParticleSystemSerializer({ system });
      assert(serializer.serializeParticleSystem()
        .includes('textureStretch: TrailRenderer.TextureStretch.CapLength(0.4)'));
      const expression = serializer.serializeValue(trail.textureStretch);
      const restored = new Function('TrailRenderer', `return (${expression})`)(TrailRenderer);
      assert.equal(restored(0.25, 1, 4), 0.5, 'factory exports retain world-space cap length');

      controls.get('mode').setValue(TrailMode.Particle);
      assert.equal(trail.mode, TrailMode.Particle);
      controls.get('mode').setValue(TrailMode.Ribbon);
      assert.equal(trail.mode, TrailMode.Ribbon);
      assert.equal(rebuilds, 2);
    } finally { system.destroy(); texture.dispose(); }
  } finally { await server.close(); }
});
