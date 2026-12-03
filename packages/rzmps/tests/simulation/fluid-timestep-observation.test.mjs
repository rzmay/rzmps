import assert from 'node:assert/strict';
import test from 'node:test';
import { FLIPSimulation } from '../../build/index.mjs';

test('velocity-only observations relax CFL without enabling pressure diagnostics', () => {
  const fluid = new FLIPSimulation({ adaptiveTimestep: true, cfl: 2, maxVelocity: 20 });
  fluid.cellSize = 0.125;
  const requested = 1 / 30;
  assert.equal(fluid.getSimulationTimestep(requested), 0.0125, 'bootstrap uses the velocity safety ceiling');
  const controls = fluid.pressureControls;
  assert.equal(controls.measureVelocity, true);
  assert.equal(controls.diagnostics, false);
  controls.report({ ...fluid.pressureStats, maxVelocity: 1 });
  assert.equal(fluid.getSimulationTimestep(requested), requested, 'slow observed fields need no extra CFL step');
  controls.report({ ...fluid.pressureStats, maxVelocity: 20 });
  assert.equal(fluid.getSimulationTimestep(requested), 0.0125, 'fast fields keep their smaller stable timestep');
});
