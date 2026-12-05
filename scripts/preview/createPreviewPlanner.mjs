import { previewFingerprints } from '../../apps/docs/scripts/preview-manifest.mjs';
import { previewDefaults } from '../../apps/docs/scripts/preview-settings.mjs';
import {
  readPreviewRevision,
  previewCompatibilityCheckpoint,
  previewCompatibilityRevisions,
} from './readPreviewRevision.mjs';

/** A legacy WebGL hash is valid only with unchanged visual inputs and the exact current toolchain. */
export function createPreviewPlanner(examples, tools, { readRevision = readPreviewRevision, source } = {}) {
  const current = previewFingerprints(examples, tools, source);
  let checkpoint;
  const legacy = new Map();
  return {
    expected: current.inputs,
    decide(example, remote, force = false) {
      const backend = example.previewSettings?.backend ?? previewDefaults.backend;
      const result = { id: example.id, backend, inputHash: current.inputs.get(example.id) };
      if (force) return { ...result, action: 'generate', reason: 'forced' };
      if (!remote) return { ...result, action: 'generate', reason: 'missing or invalid publication' };
      if (remote.inputHash === result.inputHash) return { ...result, action: 'skip', reason: 'current' };
      if (backend === 'webgl') {
        checkpoint ??= previewFingerprints(examples, {}, readRevision(previewCompatibilityCheckpoint)).sources;
        if (checkpoint.get(example.id) === current.sources.get(example.id)) {
          for (const revision of previewCompatibilityRevisions) {
            if (!legacy.has(revision))
              legacy.set(revision, previewFingerprints(examples, tools, readRevision(revision), true).inputs);
            if (legacy.get(revision).get(example.id) === remote.inputHash)
              return { ...result, action: 'skip', reason: 'compatible WebGL publication; GPU-only changes' };
          }
        }
      }
      return { ...result, action: 'generate', reason: `${backend} source, capture settings or tools changed` };
    },
  };
}
