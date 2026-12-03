/** Internal compile-time output selection; never a runtime shader branch. */
export enum SimplexOutput {
  Vector = 'vector',
  Derivative = 'derivative',
  Curl = 'curl',
  Bitangent = 'bitangent',
}
