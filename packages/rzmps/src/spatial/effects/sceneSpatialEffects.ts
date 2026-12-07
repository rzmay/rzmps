import type * as THREE from 'three';
import SpatialEffect from './SpatialEffect';

let frameDepth = 0;
let frame = 0;
const cache = new WeakMap<THREE.Object3D, { frame: number; effects: SpatialEffect[] }>();

/**
 * Runs one root simulation frame in which scene membership is read at most once per scene, shared by
 * every step, subsystem and module. Effects added to the scene during the frame apply from the next one.
 * @internal
 */
export function withSceneSpatialEffectFrame<T>(run: () => T): T {
  if (frameDepth === 0) frame += 1;
  frameDepth += 1;
  try {
    return run();
  } finally {
    frameDepth -= 1;
  }
}

/** Spatial effects in the scene, in traversal order. Outside a frame, the scene is searched on every call. @internal */
export function getSceneSpatialEffects(scene: THREE.Object3D): readonly SpatialEffect[] {
  const cached = frameDepth > 0 ? cache.get(scene) : undefined;
  if (cached?.frame === frame) return cached.effects;
  const effects: SpatialEffect[] = [];
  scene.traverse(object => {
    if (object instanceof SpatialEffect) effects.push(object);
  });
  if (frameDepth > 0) cache.set(scene, { frame, effects });
  return effects;
}
