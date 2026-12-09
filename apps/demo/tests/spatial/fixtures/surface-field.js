import * as THREE from 'three';
import { WebGPURenderer, StorageBufferAttribute } from 'three/webgpu';
import { Fn, instanceIndex, storage, vec4 } from 'three/tsl';
import { ParticleSystem, SpatialEffect, SpatialShape, BoidAffector, ParticleForceField, Particle } from '@rzmps/rzmps';

const renderer = new WebGPURenderer();
await renderer.init();
const system = new ParticleSystem({ renderers: [] });
const read = async attribute => new Float32Array(await renderer.getArrayBufferAsync(attribute));

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const count = 4096;

/** Uniform world-space samples covering the effect and its feather band. */
function samplePoints(effect, margin) {
  const bounds = effect.getWorldBounds().expandByScalar(margin);
  const size = bounds.getSize(new THREE.Vector3());
  return Array.from({ length: count }, () =>
    new THREE.Vector3(random(), random(), random()).multiply(size).add(bounds.min));
}

async function runShader(points, body) {
  const input = new StorageBufferAttribute(new Float32Array(points.flatMap(point => [...point.toArray(), 1])), 4);
  const output = new StorageBufferAttribute(new Float32Array(count * 4), 4);
  const inputNode = storage(input, 'vec4', count), outputNode = storage(output, 'vec4', count);
  renderer.compute(Fn(() => {
    outputNode.element(instanceIndex).assign(body(inputNode.element(instanceIndex).xyz));
  })().compute(count));
  const values = await read(output);
  input.dispose(); output.dispose();
  return values;
}

window.runSurfaceFieldChecks = async () => {
  const transformed = (effect, rotation, scale) => {
    effect.position.set(0.3, -0.2, 0.1);
    effect.rotation.set(...rotation);
    effect.scale.set(...scale);
    effect.updateMatrixWorld(true);
    return effect;
  };
  const effects = {
    sphere: transformed(SpatialEffect.Sphere(() => {}, { feather: 0.5 }, 1, 32, 16), [0, 0, 0], [1, 1, 1]),
    box: transformed(SpatialEffect.Box(() => {}, { feather: 0.4 }, 2, 1, 0.5), [0.4, 0.7, -0.2], [1.5, 1, 1]),
    torus: transformed(SpatialEffect.Torus(() => {}, { feather: 0.3 }, 1, 0.3, 16, 48), [1.1, 0, 0.3], [1, 1, 1]),
    invertedSphere: transformed(SpatialEffect.Sphere(() => {}, { inverted: true }, 1, 32, 16), [0, 0, 0], [1, 1, 1]),
    // Analytic shapes are exact on both backends.
    sphereShape: transformed(new SpatialEffect(() => {}, { feather: 0.5, ...SpatialShape.Sphere(1) }),
      [0, 0, 0], [1, 1, 1]),
    boxShape: transformed(
      new SpatialEffect(() => {}, { feather: 0.4, ...SpatialShape.Box(new THREE.Vector3(2, 1, 0.5)) }),
      [0.4, 0.7, -0.2], [1.5, 1, 1]),
    capsuleShape: transformed(new SpatialEffect(() => {}, { feather: 0.3, ...SpatialShape.Capsule(0.4, 1) }),
      [1.1, 0, 0.3], [1, 1, 1]),
  };
  const strength = {};
  for (const [name, effect] of Object.entries(effects)) {
    effect.syncGPUTransform(system);
    const points = samplePoints(effect, 0.2);
    const gpu = await runShader(points, position => vec4(effect.testGPU({ position }, {}), 0, 0, 0));
    let sum = 0, max = 0, disagreements = 0;
    points.forEach((point, index) => {
      const cpu = effect.getFeather(point), error = Math.abs(cpu - gpu[index * 4]);
      sum += error; max = Math.max(max, error);
      if ((cpu >= 1) !== (gpu[index * 4] >= 1 - 1e-4) && error > 0.05) disagreements += 1;
    });
    strength[name] = { mean: sum / count, max, disagreements: disagreements / count };
  }

  const torus = new BoidAffector({ geometry: new THREE.TorusGeometry(1, 0.3, 16, 48) });
  const affector = transformed(torus, [0.6, 0.2, 0], [1.2, 1, 1]);
  affector.syncGPUTransform(system);
  const points = samplePoints(affector, 1);
  const gpu = await runShader(points, position => {
    const sample = affector.samplePointGPU(position);
    return vec4(sample.point, sample.inside.select(1, 0));
  });
  let pointSum = 0, pointMax = 0, insideErrors = 0;
  points.forEach((point, index) => {
    const cpu = affector.samplePoint(point);
    const error = cpu.distanceTo(new THREE.Vector3(gpu[index * 4], gpu[index * 4 + 1], gpu[index * 4 + 2]));
    pointSum += error; pointMax = Math.max(pointMax, error);
    if (affector.containsWorldPosition(point) !== (gpu[index * 4 + 3] > 0.5)) insideErrors += 1;
  });
  // Radial falloff samples the same surface field on CPU and GPU, so the two must agree closely.
  const falloff = {};
  const fields = {
    geometry: transformed(
      ParticleForceField.Box({ gravity: 1, radialFalloff: true }, 2, 1, 1), [0.4, 0.7, -0.2], [1, 1, 1]),
    shape: transformed(new ParticleForceField({ gravity: 1, radialFalloff: true, ...SpatialShape.Capsule(0.4, 1) }),
      [1.1, 0, 0.3], [1, 1, 1]),
  };
  for (const [name, field] of Object.entries(fields)) {
    field.syncGPUTransform(system);
    const fieldPoints = samplePoints(field, 0);
    const values = await runShader(fieldPoints, position => vec4(field.getFalloffGPU({ position }), 0, 0, 0));
    let sum = 0, max = 0;
    fieldPoints.forEach((point, index) => {
      const error = Math.abs(field.getFalloff(new Particle(), point) - values[index * 4]);
      sum += error; max = Math.max(max, error);
    });
    falloff[name] = { mean: sum / count, max };
  }
  return { strength, falloff, boid: { mean: pointSum / count, max: pointMax, insideErrors: insideErrors / count } };
};
window.ready = true;
