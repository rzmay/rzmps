/** Diagnostic checkpoints shared by iterative and multigrid pressure projection. @internal */
export enum PressureTracePhase {
  Initial = 'initial',
  PreSmoothing = 'preSmoothing',
  Restriction = 'restriction',
  CoarseSolve = 'coarseSolve',
  Prolongation = 'prolongation',
  PostSmoothing = 'postSmoothing',
  Completion = 'completion',
}
