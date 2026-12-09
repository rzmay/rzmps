import type Collision from './Collision';

/**
 * Identifies Collision modules without importing the class, so systems that never use collision do not
 * bundle it or its backends.
 */
export default function isCollisionModule(value: unknown): value is Collision {
  return (value as { isCollision?: unknown } | null)?.isCollision === true;
}
