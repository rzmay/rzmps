/** Action when a decal's receiver leaves its owning scene. */
export enum SurfaceLossPolicy {
  /** Remove the decal and dispose its registered emission source. This is the default. */
  Destroy = 'destroy',
  /** Project onto a receiver behind the old surface within maxDistance; destroy if none is found. */
  Reproject = 'reproject',
  /** Retain the decal on the detached receiver until its normal lifetime expires. */
  None = 'none',
}
