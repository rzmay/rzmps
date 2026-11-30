import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Particle, ParticleSystem, TrailRenderer, createGPUParticleBufferState } from '../../build/index.mjs';

test('ribbon selection follows stable IDs through reordering and deaths', () => {
  const system = new ParticleSystem({ emitters: [], renderers: [] });
  const particles = Array.from({ length: 8 }, (_, index) => {
    const particle = new Particle({ lifetime: 10 });
    particle.id = `gpu:${index}:2`; particle.startTime = index;
    return particle;
  });
  system.particles.push(...particles);
  const context = { system, deltaTime: 0, events: [] };
  const selected = count => particles.map(particle => Array.from({ length: count }, (_, index) =>
    TrailRenderer.RibbonCondition(count, index)(particle, 0, context)));
  const before = selected(3);
  system.particles.reverse(); particles[1].alive = false;
  const after = selected(3);
  particles.forEach((particle, index) => assert.deepEqual(after[index],
    index === 1 ? [false, false, false] : before[index]));
  system.destroy();
});

test('ribbon geometry and condition share identity assignment while sorting each strand by age', () => {
  const particles = Array.from({ length: 8 }, (_, index) => {
    const particle = new Particle(); particle.id = `gpu:${index}:1`; particle.startTime = 8 - index;
    return particle;
  });
  const map = new THREE.Texture(), renderer = new TrailRenderer({
    ribbonCount: 2, texture: map, minimumVertexDistance: 0,
  });
  renderer.particles = [...particles].reverse();
  const paths = renderer.getRibbonPaths();
  for (const [ribbon, path] of paths.entries()) {
    const expected = particles.filter(particle => renderer.RibbonCondition(ribbon)(particle))
      .sort((a, b) => a.startTime - b.startTime).map(particle => particle.id);
    assert.deepEqual(path.map(point => point.particleId), expected);
  }
  renderer.destroy(); map.dispose();
});

test('uploaded CPU IDs and their clones use GPU identity without changing public IDs', () => {
  const particles = Array.from({ length: 8 }, () => new Particle());
  const ids = particles.map(particle => particle.id);
  const buffers = createGPUParticleBufferState(particles, 8, undefined, (_particle, index) => index + 2);
  for (let index = 0; index < particles.length; index++) {
    const expected = ((index ^ (index + 2)) >>> 0) % 3;
    const condition = TrailRenderer.RibbonCondition(3, expected);
    assert(condition(particles[index]));
    assert(condition(particles[index].clone()));
    assert.equal(particles[index].id, ids[index]);
  }
  buffers.dispose();
});

test('CPU-only string IDs select exactly one ribbon without a population scan', () => {
  const particle = new Particle();
  const choices = [0, 1, 2].map(index => TrailRenderer.RibbonCondition(3, index)(particle));
  assert.equal(choices.filter(Boolean).length, 1);
  assert.deepEqual([0, 1, 2].map(index => TrailRenderer.RibbonCondition(3, index)(particle.clone())), choices);
});
