import { test } from 'node:test';
import assert from 'node:assert/strict';
import { perlin3, worley3, cloudNoise, rng } from '../src/noise.js';

test('rng: misma semilla, misma secuencia; entre 0 y 1', () => {
  const a = rng(3), b = rng(3), c = rng(4);
  const xa = [a(), a(), a()], xb = [b(), b(), b()];
  assert.deepEqual(xa, xb);
  assert.notDeepEqual(xa, [c(), c(), c()]);
  for (const x of xa) assert.ok(x >= 0 && x < 1);
});

test('perlin3 y worley3 se repiten con su período en cada eje', () => {
  const p = perlin3(4, 1), w = worley3(5, 2);
  for (const [x, y, z] of [[0.3, 1.7, 2.2], [3.9, 0.1, 0.5], [0, 0, 0]]) {
    for (const [f, n] of [[p, 4], [w, 5]]) {
      const v = f(x, y, z);
      assert.ok(Math.abs(f(x + n, y, z) - v) < 1e-9);
      assert.ok(Math.abs(f(x, y + n, z) - v) < 1e-9);
      assert.ok(Math.abs(f(x, y, z - n) - v) < 1e-9);
    }
  }
  // rangos
  for (let i = 0; i < 200; i++) { const x = i * 0.137, y = i * 0.071, z = i * 0.29; assert.ok(Math.abs(p(x, y, z)) <= 1.2); const v = w(x, y, z); assert.ok(v >= 0 && v <= 1); }
});

test('cloudNoise: tamaños, bytes, determinista por semilla y sin costura', () => {
  const a = cloudNoise({ size: 16, detailSize: 8, seed: 5 });
  assert.equal(a.shape.length, 16 ** 3);
  assert.equal(a.detail.length, 8 ** 3);
  assert.ok(a.shape instanceof Uint8Array);
  assert.equal(Math.min(...a.shape), 0);
  assert.equal(Math.max(...a.shape), 255);
  assert.deepEqual(cloudNoise({ size: 16, detailSize: 8, seed: 5 }).shape, a.shape);
  assert.notDeepEqual(cloudNoise({ size: 16, detailSize: 8, seed: 6 }).shape, a.shape);
  // sin costura: la diferencia entre la última y la primera fila es como entre filas vecinas
  const n = 16, at = (x, y, z) => a.shape[x + n * (y + n * z)];
  let borde = 0, interior = 0;
  for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) { borde += Math.abs(at(n - 1, y, z) - at(0, y, z)); interior += Math.abs(at(7, y, z) - at(8, y, z)); }
  assert.ok(borde < interior * 2.5, `costura: ${borde} vs ${interior}`);
});
