// Resources created by library factories and defaults, which the component using them may release.
// A WeakSet keeps the mark attached to the resource itself, so it survives option spreading.
const libraryCreatedResources = new WeakSet<object>();

/** Marks a resource created by the library on the caller's behalf. */
export function libraryCreated<T extends object>(resource: T): T {
  libraryCreatedResources.add(resource);
  return resource;
}

/** Whether a component may release `resource`: an explicit choice wins, otherwise only library-created ones. */
export function ownsResource(resource: object | undefined, explicit?: boolean): boolean {
  return resource !== undefined && (explicit ?? libraryCreatedResources.has(resource));
}
