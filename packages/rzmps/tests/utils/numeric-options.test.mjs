import assert from 'node:assert/strict';
import test from 'node:test';
import { clampFinite, normalizeRange } from '../../src/utils/numericOptions.utils.ts';

test('numeric tuning retains valid values, clamps limits and replaces non-finite input', () => {
  assert.equal(clampFinite(0.75, 0, 1, 0.5), 0.75);
  assert.equal(clampFinite(-2, 0, 1, 0.5), 0);
  assert.equal(clampFinite(4, 0, 1, 0.5), 1);
  for (const value of [NaN, Infinity, -Infinity]) assert.equal(clampFinite(value, 0, 1, 0.5), 0.5);
});

test('remapping ranges recover from unordered/non-finite input without changing valid ranges', () => {
  assert.deepEqual(normalizeRange([0.25, 2]), [0.25, 2]);
  assert.deepEqual(normalizeRange([3, 1]), [3, 4]);
  assert.deepEqual(normalizeRange([NaN, Infinity]), [0, 1]);
  assert.deepEqual(normalizeRange([-2, -1], [0, 1], 0), [0, 1]);
});
