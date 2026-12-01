import type { FluidSimulationOptions } from './FluidSimulation';
import type { ValueByParameter } from '../values/valueByParameter.types';
import type { DynamicValue } from '../values/dynamicValue.types';
import type { PressureSolver } from '../enums/PressureSolver';
import type { AdvectionMethod } from '../enums/AdvectionMethod';
import type { MultigridOptions } from '../simulation/multigrid.types';

export interface GasSimulationOptions extends FluidSimulationOptions {
  /** Discover all compatible SpatialEffects, including force fields. Defaults to false. */
  supportSpatialEffects?: boolean;
  /** Opt into sampling ordinary ParticleForceFields directly on gas cells. Defaults to false. */
  supportForceFields?: boolean;
  /** Physical specific-temperature interval shared by simulation modifiers, independent of rendering. */
  temperatureRange: [number, number];
  /** Physical density interval shared by simulation modifiers, independent of rendering. */
  densityRange: [number, number];
  /** Nonnegative temperature-driven turbulenceNoiseStrength multiplier. Omitted means no shader evaluation. */
  turbulenceNoiseStrengthByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of turbulenceNoiseStrength; omitted means one without shader evaluation. */
  turbulenceNoiseStrengthByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature-driven multiplier of vorticityStrength; omitted means one without shader evaluation. */
  vorticityStrengthByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of vorticityStrength; omitted means one without shader evaluation. */
  vorticityStrengthByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature-driven multiplier of densityDissipation; omitted means one without shader evaluation. */
  densityDissipationByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of densityDissipation; omitted means one without shader evaluation. */
  densityDissipationByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature multiplier of temperatureDissipation; omitted means no shader evaluation. */
  temperatureDissipationByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of temperatureDissipation; omitted means one without shader evaluation. */
  temperatureDissipationByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature-driven multiplier of velocityDissipation; omitted means one without shader evaluation. */
  velocityDissipationByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of velocityDissipation; omitted means one without shader evaluation. */
  velocityDissipationByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature-driven multiplier of colorDissipation; omitted means one without shader evaluation. */
  colorDissipationByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of colorDissipation; omitted means one without shader evaluation. */
  colorDissipationByDensity?: ValueByParameter<number>;
  /** Nonnegative temperature-driven turbulenceNoiseFrequency multiplier. Omitted means no shader evaluation. */
  turbulenceNoiseFrequencyByTemperature?: ValueByParameter<number>;
  /** Nonnegative density-driven multiplier of turbulenceNoiseFrequency; omitted means one without shader evaluation. */
  turbulenceNoiseFrequencyByDensity?: ValueByParameter<number>;

  /** Explicit initial reserve. Omission derives source/receiver demand during prepare(), rounded geometrically. */
  initialBrickCapacity: number;
  /** Recommended default is Auto. Supplying multigrid alone implies Multigrid. */
  pressureSolver: PressureSolver;
  /** Optional cycle tuning; explicit pressureSolver always takes precedence. */
  multigrid?: MultigridOptions;
  /** Maximum resident bricks; omission uses maxActiveBricks. */
  maxBrickCapacity: number;
  /** Resident brick limit, also settable via maxBrickCapacity. Omission uses device and logical limits. */
  maxActiveBricks: number;
  /** Defaults to SemiLagrangian. MacCormack enables experimental bounded higher-order transport. */
  advectionMethod: AdvectionMethod;
  /** Exponential density decay rate in inverse seconds. Zero preserves density. */
  densityDissipation: number;
  /** Density below this value is cleared along with its temperature and color. */
  densityCutoff: number;
  /** Exponential specific-temperature decay rate in inverse seconds. Zero preserves temperature. */
  temperatureDissipation: number;
  /** Specific color relaxation toward neutral white, in inverse seconds. Zero preserves particle color.
   * White reveals the VolumeRenderer's base color; density dissipation removes concentration separately.
   */
  colorDissipation: number;
  /** Exponential velocity decay rate in inverse seconds. Zero preserves velocity. */
  velocityDissipation: number;
  buoyancy: number;
  weight: number;
  /** Emitted mass per second, multiplied by particle mass and alpha; independent of cell size. */
  sourceStrength: number;
  /** Velocity relaxation per unit deposited mass concentration; independent of source discretization. */
  velocitySourceStrength: number;
  sourceTemperature: number;
  temperatureOverLifetime: DynamicValue<number>;
  /** Scalar diffusivity in world units squared per second. Zero disables diffusion. */
  scalarDiffusion: number;
  /** Curl-confinement strength; restores small-scale rotation lost to advection. */
  vorticityStrength: number;
  /** Independent animated noise acceleration in simulation units per second squared. */
  turbulenceNoiseStrength: number;
  turbulenceNoiseFrequency: number;
  turbulenceNoiseSpeed: number;
  turbulenceNoiseOctaves: number;
}
