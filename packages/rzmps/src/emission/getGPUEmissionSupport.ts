import type ParticleSystem from '../core/ParticleSystem';
import type { ParticleSystemGPUEmissionSupportReport } from '../core/particleSystem.types';
import isCollisionModule from '../modules/isCollisionModule';

/** Audits emitter and subsystem GPU support without changing the emission graph. */
export default function getGPUEmissionSupport(system: ParticleSystem): ParticleSystemGPUEmissionSupportReport {
  const emitters = system.emitters.map(emitter => emitter.getGPUEmissionSupport());
  const reasons = emitters.flatMap((report, index) =>
    report.supported ? [] : report.reasons.map(reason => `Emitter ${index}: ${reason}`),
  );
  const subsystems: ParticleSystemGPUEmissionSupportReport['subsystems'] = [];

  system.subSystems.forEach((options, subSystem) => {
    const subReasons: string[] = [];
    if (typeof options.shouldEmit === 'function' && !options.shouldEmitGPU) {
      subReasons.push('Subsystem shouldEmit function requires an explicit GPU predicate.');
    }
    if (options.emitOnCollision && !system.modules.some(module => isCollisionModule(module) && module.supportsGPU)) {
      subReasons.push('Collision-triggered GPU emission requires a GPU collision event producer.');
    }
    const childReport = subSystem.getGPUEmissionSupport();
    subReasons.push(...childReport.reasons.map(reason => `Child: ${reason}`));

    subsystems.push({
      system: subSystem,
      supported: subReasons.length === 0,
      reasons: subReasons,
    });
  });

  reasons.push(
    ...subsystems.flatMap((report, index) =>
      report.supported ? [] : report.reasons.map(reason => `Subsystem ${index}: ${reason}`),
    ),
  );

  return {
    supported: reasons.length === 0,
    reasons,
    emitters,
    subsystems,
  };
}
