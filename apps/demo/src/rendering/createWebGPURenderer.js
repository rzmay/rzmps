import * as THREE from 'three';
import {
  AmbientLightNode,
  DirectionalLightNode,
  HemisphereLightNode,
  PointLightNode,
  RectAreaLightNode,
  SpotLightNode,
  WebGPURenderer,
} from 'three/webgpu';
import { RectAreaLightTexturesLib } from 'three/examples/jsm/lights/RectAreaLightTexturesLib.js';

export async function createWebGPURenderer(defaultProps) {
  const renderer = new WebGPURenderer(defaultProps);

  RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

  if (!renderer.library.getLightNodeClass(THREE.AmbientLight))
    renderer.library.addLight(AmbientLightNode, THREE.AmbientLight);
  if (!renderer.library.getLightNodeClass(THREE.DirectionalLight))
    renderer.library.addLight(DirectionalLightNode, THREE.DirectionalLight);
  if (!renderer.library.getLightNodeClass(THREE.HemisphereLight))
    renderer.library.addLight(HemisphereLightNode, THREE.HemisphereLight);
  if (!renderer.library.getLightNodeClass(THREE.PointLight))
    renderer.library.addLight(PointLightNode, THREE.PointLight);
  if (!renderer.library.getLightNodeClass(THREE.RectAreaLight))
    renderer.library.addLight(RectAreaLightNode, THREE.RectAreaLight);
  if (!renderer.library.getLightNodeClass(THREE.SpotLight)) renderer.library.addLight(SpotLightNode, THREE.SpotLight);

  await renderer.init();

  if (globalThis.rzmpsPreviewReport) {
    let graphId = 0;
    renderer.debug.onNodeBuilderCreated = (builder, node) => {
      const build = builder.buildAsync.bind(builder);
      const setStage = builder.setShaderStage.bind(builder);
      builder.setShaderStage = stage => {
        void globalThis.rzmpsPreviewReport({
          phase: 'graph-stage',
          name: node.name || node.type,
          nodeId: node.id,
          buildStage: builder.buildStage,
          shaderStage: stage,
        });
        return setStage(stage);
      };
      builder.buildAsync = async () => {
        const id = ++graphId,
          started = performance.now();
        const details = { graphId: id, name: node.name || node.type, nodeId: node.id };
        void globalThis.rzmpsPreviewReport({ phase: 'graph-start', ...details });
        try {
          const result = await build();
          void globalThis.rzmpsPreviewReport({
            phase: 'graph-ready',
            ...details,
            durationMs: performance.now() - started,
          });
          return result;
        } catch (error) {
          void globalThis.rzmpsPreviewReport({ phase: 'graph-failed', ...details, message: error.message });
          throw error;
        }
      };
    };
  }

  return renderer;
}
