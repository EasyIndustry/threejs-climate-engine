import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createClimate, defineWeather, sunLight, skyColors, lighting, MIN_DIRECTION_ELEVATION } from '../src/index.js';
import { toPreset, attach, PRESET_KEYS } from '../adapters/render-engine.js';

const BA = { timezone: 'America/Argentina/Buenos_Aires', lat: -34.6037, lon: -58.3816 };
const hex = /^#[0-9a-f]{6}$/;

test('el sol se apaga debajo del horizonte y es más cálido cerca de él', () => {
  assert.equal(sunLight(-5).intensity, 0);
  const alto = sunLight(60), bajo = sunLight(4);
  assert.ok(alto.intensity > 0.9 && bajo.intensity < alto.intensity);
  const azul = (h) => parseInt(h.slice(5, 7), 16);
  assert.ok(azul(bajo.color) < azul(alto.color), 'cerca del horizonte tiene menos azul');
  assert.ok(sunLight(60, 1).intensity < 0.15, 'con el cielo cubierto casi no hay sol directo');
});

test('cielo: colores válidos en todas las elevaciones, la noche más oscura que el día', () => {
  for (let e = -30; e <= 90; e += 5) { const s = skyColors(e, 0.4); assert.match(s.top, hex); assert.match(s.bottom, hex); }
  const brillo = (h) => [1, 3, 5].reduce((a, i) => a + parseInt(h.slice(i, i + 2), 16), 0);
  assert.ok(brillo(skyColors(-20).top) < brillo(skyColors(40).top) / 3);
  const L = lighting(-20);
  assert.ok(L.ambient.intensity > 0 && L.ambient.intensity < 0.1, 'de noche queda un poco de ambiente');
});

test('createClimate: fecha y hora del lugar, times(), state() completo', () => {
  const c = createClimate({ ...BA, date: '2026-06-21', time: '09:00' });
  assert.equal(c.get().time, '09:00');
  assert.equal(c.get().instant, '2026-06-21T12:00:00.000Z');
  const t = c.times();
  assert.deepEqual([t.sunrise, t.solarNoon, t.sunset], ['08:00', '12:55', '17:50']);
  const s = c.state();
  assert.ok(s.sun.azimuth > 40 && s.sun.azimuth < 70, 'a las 9 de junio, al noreste');
  assert.ok(s.sun.direction[0] > 0 && s.sun.direction[2] < 0, 'noreste = +X, -Z');
  assert.match(s.sun.color, hex);
  c.set({ time: '13:00' }); assert.equal(c.get().date, '2026-06-21');
  c.advance(90); assert.equal(c.get().time, '14:30');
});

test('de noche la dirección del sol no baja del horizonte (una luz desde abajo ilumina desde abajo)', () => {
  const c = createClimate({ ...BA, date: '2026-06-21', time: '23:00' });
  const s = c.state();
  assert.equal(s.sun.above, false);
  assert.equal(s.sun.intensity, 0);
  assert.ok(s.sun.direction[1] >= Math.sin(MIN_DIRECTION_ELEVATION * Math.PI / 180) - 1e-12);
  assert.ok(s.sun.trueDirection[1] < 0);
  assert.ok(Math.hypot(...s.sun.direction) > 0.999);
});

test('climas con nombre y a mano; claves desconocidas son error', () => {
  const c = createClimate({ ...BA, weather: 'overcast' });
  assert.equal(c.get().clouds, 1);
  c.set({ clouds: 0.5 }); assert.equal(c.get().weather, null);
  defineWeather('tormenta', { clouds: 1, haze: 0.5 });
  c.set({ weather: 'tormenta' }); assert.equal(c.get().haze, 0.5);
  assert.throws(() => c.set({ weather: 'granizo' }), /clima desconocido/);
  assert.throws(() => c.set({ hora: '12:00' }), /clave desconocida/);
  assert.throws(() => c.set({ clouds: 2 }), /de 0 a 1/);
});

test('cambiar de zona horaria mantiene la hora de reloj', () => {
  const c = createClimate({ ...BA, date: '2026-06-21', time: '10:00' });
  c.set({ timezone: -5 });
  assert.equal(c.get().time, '10:00');
});

test('onChange avisa con el estado y se puede sacar', () => {
  const c = createClimate(BA);
  const vistos = [];
  const sacar = c.onChange((s) => vistos.push(s.local.time));
  c.set({ time: '15:00' }); sacar(); c.set({ time: '16:00' });
  assert.deepEqual(vistos, ['15:00']);
});

test('toPreset: solo claves del preset del motor, colores hex y números finitos', () => {
  const c = createClimate({ ...BA, date: '2026-12-21', time: '19:40', weather: 'partly' });
  const p = toPreset(c.state());
  for (const k of Object.keys(p)) assert.ok(PRESET_KEYS.includes(k), `clave ${k}`);
  const revisar = (o) => { for (const v of Object.values(o)) { if (typeof v === 'number') assert.ok(Number.isFinite(v)); else if (typeof v === 'string') assert.match(v, hex); else if (Array.isArray(v)) v.forEach((x) => assert.ok(Number.isFinite(x))); else revisar(v); } };
  revisar(p);
});

const motorRepo = new URL('../../threejs-render-engine/src/presets.js', import.meta.url);
test('toPreset pasa el filtro de mergePreset de threejs-render-engine (si está al lado)', { skip: !existsSync(motorRepo) && 'no está threejs-render-engine al lado' }, async () => {
  const { resolvePreset, mergePreset } = await import(motorRepo.href);
  const c = createClimate(BA);
  for (const time of ['03:00', '08:10', '12:00', '17:45']) {
    c.set({ time });
    assert.doesNotThrow(() => mergePreset(resolvePreset('studio'), toPreset(c.state())));
  }
});

test('attach: aplica al enganchar, limita la frecuencia, aplica la última y detach restaura', async () => {
  const tweaks = [];
  let preset = { sun: { intensity: 2 }, hemisphere: { intensity: 1 }, environment: { intensity: 0.3 }, fog: { near: 2, far: 5 } };
  const motor = { get preset() { return structuredClone(preset); }, tweak: (o) => tweaks.push(o), setPreset: (p) => { preset = p; tweaks.push('restaurado'); } };
  const c = createClimate({ ...BA, date: '2026-06-21', time: '12:00' });
  const h = attach(motor, c, { maxFps: 20 });
  assert.equal(tweaks.length, 1);
  assert.ok(tweaks[0].sun.intensity <= 2, 'escala con el sol del preset');
  for (let i = 0; i < 10; i++) c.advance(1);
  assert.equal(tweaks.length, 1, 'ráfaga: todavía nada');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(tweaks.length, 2, 'una sola aplicación después de la ráfaga');
  c.set({ time: '12:30' });
  h.detach();
  assert.equal(tweaks.at(-1), 'restaurado');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(tweaks.at(-1), 'restaurado', 'después de detach no aplica más');
});
