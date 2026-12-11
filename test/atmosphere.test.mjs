import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skyScattering, cloudCoverage, heightProfile, layerDistance, starVisibility, gradientMix, panoramaDirection, directionToPanorama, skyQuality, SKY_QUALITY, windOffset, EARTH_RADIUS } from '../src/index.js';

const cerca = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test('skyScattering: la neblina enturbia el cielo', () => {
  const limpio = skyScattering({ haze: 0, clouds: 0 }), turbio = skyScattering({ haze: 1, clouds: 0 });
  assert.ok(turbio.turbidity > limpio.turbidity);
  assert.ok(turbio.mieCoefficient > limpio.mieCoefficient);
  assert.ok(turbio.rayleigh < limpio.rayleigh);
  assert.ok(limpio.turbidity >= 2 && turbio.turbidity <= 20);
  assert.ok(skyScattering({ clouds: 1 }).turbidity > limpio.turbidity);
  assert.deepEqual(skyScattering(), limpio);
});

test('cloudCoverage: de 0 a 1, con corrimiento', () => {
  assert.equal(cloudCoverage(0), 0);
  assert.equal(cloudCoverage(1), 1);
  assert.ok(cloudCoverage(0.5) < 0.5 && cloudCoverage(0.5) > 0.3);
  assert.equal(cloudCoverage(1, 0.5), 1);
  assert.equal(cloudCoverage(0.2, -1), 0);
  assert.ok(cloudCoverage(0.5, 0.1) > cloudCoverage(0.5));
});

test('heightProfile: cero afuera de la capa, máximo abajo del medio', () => {
  assert.equal(heightProfile(0), 0);
  assert.equal(heightProfile(1), 0);
  assert.equal(heightProfile(-0.2), 0);
  assert.equal(heightProfile(1.3), 0);
  assert.ok(heightProfile(0.3) > heightProfile(0.9));
  assert.ok(heightProfile(0.3) > heightProfile(0.02));
  for (let h = 0; h <= 1; h += 0.05) { const v = heightProfile(h); assert.ok(v >= 0 && v <= 1); }
});

test('layerDistance: vertical = la altura; en el horizonte, finita por la curvatura', () => {
  cerca(layerDistance(0, 1500, 1), 1500, 0.5); // la parábola suma t²/2R ≈ 0,18 m
  cerca(layerDistance(100, 1500, 1), 1400, 0.5);
  cerca(layerDistance(0, 1500, 0), Math.sqrt(2 * 1500 * EARTH_RADIUS), 1e-3);
  // a 30° de elevación, casi el doble que vertical
  const d = layerDistance(0, 2000, 0.5);
  assert.ok(d > 3990 && d < 4000);
  // la altura de la parábola en esa distancia es la pedida
  for (const dy of [0, 0.01, 0.2, 0.9]) { const t = layerDistance(0, 3000, dy); cerca(t * dy + (t * t) / (2 * EARTH_RADIUS), 3000, 1e-6 * 3000); }
  // desde arriba mirando abajo la alcanza; mirando arriba, nunca
  cerca(layerDistance(3000, 1000, -1), 2000, 0.5);
  assert.equal(layerDistance(3000, 1000, 0.5), Infinity);
});

test('starVisibility y gradientMix: de noche sí, de día no', () => {
  assert.equal(starVisibility({ elevation: 30 }), 0);
  assert.equal(starVisibility({ elevation: -30 }), 1);
  assert.ok(starVisibility({ elevation: -30, clouds: 1 }) < 0.5);
  assert.ok(starVisibility({ elevation: -30, haze: 1 }) < 0.2);
  assert.equal(gradientMix({ elevation: 40 }), 0);
  assert.equal(gradientMix({ elevation: -20 }), 1);
  assert.ok(gradientMix({ elevation: 40, clouds: 1 }) > 0.5);
});

test('panorama: dirección ↔ uv, ida y vuelta', () => {
  for (const [u, v] of [[0.5, 0.5], [0.1, 0.9], [0.8, 0.05], [0.3, 1]]) {
    const d = panoramaDirection(u, v);
    cerca(Math.hypot(...d), 1, 1e-9);
    const [u2, v2] = directionToPanorama(d);
    cerca(v2, v, 1e-9);
    if (v < 1) cerca(u2, u, 1e-9);
  }
  assert.deepEqual(panoramaDirection(0.5, 0).map((x) => Math.round(x * 1e9) / 1e9), [1, 0, 0]);
  cerca(panoramaDirection(0.2, 1)[1], 1);
});

test('skyQuality: las tres, más pasos cuanto más alta; error con otra', () => {
  assert.deepEqual(Object.keys(SKY_QUALITY), ['baja', 'media', 'alta']);
  assert.ok(skyQuality('baja').steps < skyQuality('media').steps && skyQuality('media').steps < skyQuality('alta').steps);
  assert.throws(() => skyQuality('ultra'), /calidad desconocida/);
});

test('windOffset: dirección normalizada × velocidad × tiempo', () => {
  assert.deepEqual(windOffset([3, 4], 10, 2), [12, 16]);
  assert.deepEqual(windOffset([0, 0], 10, 2), [0, 0]);
});
