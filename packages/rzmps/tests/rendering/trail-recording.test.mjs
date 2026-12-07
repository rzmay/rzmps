import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Particle, ParticleSystem, TrailRenderer, TrailMode } from '../../build/index.mjs';

// Trails record history on every simulation step; only the drawn step builds geometry.
const run = advance => {
  const trail = new TrailRenderer({
    texture: new THREE.Texture(), mode: TrailMode.Particle, minimumVertexDistance: 0.001, lifetime: 1,
  });
  const system = new ParticleSystem({ emitters: [], renderers: [trail], gravityModifier: 0, duration: 100 });
  const particle = new Particle({ lifetime: 10, velocity: new THREE.Vector3(1, 0, 0) });
  system.particles.push(particle);
  advance(system);
  const points = trail.trails.get(particle.id).points.map(point => [point.position.x, point.createdAt]);
  const elapsed = trail.elapsedTime;
  system.destroy();
  return { points, elapsed };
};

test('a multi-frame advance records the same trail history as separately drawn frames', () => {
  // 0.04 s is below the default 1/24 s simulation step, so each frame is exactly one step.
  const drawn = run(system => { for (let i = 0; i < 6; i++) system.advanceFrames(1, 0.04); });
  const advanced = run(system => system.advanceFrames(6, 0.04));
  assert.equal(drawn.points.length, 6);
  assert.deepEqual(advanced.points, drawn.points);
  assert(Math.abs(advanced.elapsed - 0.24) < 1e-9, 'the trail clock covers every step');
});

test('catch-up substeps record trail history and advance the trail clock', () => {
  // One 0.24 s frame runs as six 1/24 s substeps; only the last is drawn.
  const substepped = run(system => system.advanceFrames(1, 0.24));
  assert.equal(substepped.points.length, 6);
  assert(Math.abs(substepped.elapsed - 0.24) < 1e-9);
});

test('renderer step time covers skipped steps and falls back to deltaTime outside system steps', async () => {
  const { Renderer } = await import('../../build/index.mjs');
  const draws = [];
  class Clock extends Renderer {
    setup() {}
    destroy() {}
    clear() {}
    _update(_particles, _system, deltaTime) { draws.push(this.takeSteppedTime(deltaTime)); }
  }
  const renderer = new Clock();
  const system = new ParticleSystem({ emitters: [], renderers: [renderer], duration: 100 });
  system.advanceFrames(1, 0.24);
  system.advanceFrames(3, 0.04);
  renderer.update([], system, 0.5);
  assert.equal(draws.length, 3, 'only drawn steps update the renderer');
  assert(Math.abs(draws[0] - 0.24) < 1e-9 && Math.abs(draws[1] - 0.12) < 1e-9);
  assert.equal(draws[2], 0.5);
  system.destroy();
});
