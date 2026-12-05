import { Emitter, LightRenderer, ParticleSystem, SpriteRenderer, Textures } from '@rzmps/rzmps';

/** Hold a real grouped-light result briefly so capture must settle it before drawing. */
export default function gpuLightReadback() {
  const light = new LightRenderer({ count: 2, brightness: 2 });
  const update = light.updateGPU.bind(light);
  let wrapped;
  light.updateGPU = (...args) => {
    const result = update(...args);
    const grouping = light._gpuGrouping;
    if (grouping && grouping !== wrapped) {
      wrapped = grouping;
      const readback = grouping.readback.bind(grouping);
      grouping.readback = async () => {
        const particles = await readback();
        await new Promise(resolve => setTimeout(resolve, 50));
        return particles;
      };
    }
    return result;
  };
  return new ParticleSystem({
    gpuProcessing: true,
    gravityModifier: 0,
    maxParticles: 8,
    emitters: new Emitter({ bursts: { time: 0, count: 8 }, initialValues: { lifetime: 10, scale: 0.2 } }),
    renderers: [new SpriteRenderer(Textures.Circle, { softParticles: false }), light],
  });
}
