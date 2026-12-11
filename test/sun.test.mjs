import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition, sunTimes, sunDirection, refraction, HORIZON_ZENITH } from '../src/sun.js';
import { localToInstant, instantToLocal, offsetMinutes, parseTime } from '../src/time.js';

const BA = { lat: -34.6037, lon: -58.3816, tz: 'America/Argentina/Buenos_Aires' };
const MADRID = { lat: 40.4168, lon: -3.7038, tz: 'Europe/Madrid' };
const cerca = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const minutos = (ms, tz) => instantToLocal(ms, tz).minutes;
const RAD = Math.PI / 180;

function dia(lugar, fecha) {
  return sunTimes(localToInstant(fecha, 0, lugar.tz), lugar.lat, lugar.lon);
}

test('referencia externa (timeanddate.com): Buenos Aires en los solsticios de 2026', () => {
  for (const [fecha, salida, mediodia, puesta, altura] of [
    ['2026-06-21', '08:00', '12:55', '17:50', 32.0],
    ['2026-12-21', '05:37', '12:51', '20:06', 78.8],
  ]) {
    const t = dia(BA, fecha);
    cerca(minutos(t.sunrise, BA.tz), parseTime(salida), 1.5, `salida ${fecha}`);
    cerca(minutos(t.solarNoon, BA.tz), parseTime(mediodia), 1.5, `mediodía ${fecha}`);
    cerca(minutos(t.sunset, BA.tz), parseTime(puesta), 1.5, `puesta ${fecha}`);
    cerca(sunPosition(t.solarNoon, BA.lat, BA.lon).elevation, altura, 0.15, `altura al mediodía ${fecha}`);
  }
});

test('al mediodía solar la elevación es 90 − |lat − declinación| y el sol está al norte o al sur', () => {
  for (const [lugar, fecha, azEsperado] of [[BA, '2026-06-21', 0], [BA, '2026-03-10', 0], [MADRID, '2026-06-21', 180], [MADRID, '2026-12-21', 180]]) {
    const t = dia(lugar, fecha);
    const p = sunPosition(t.solarNoon, lugar.lat, lugar.lon);
    cerca(p.trueElevation, 90 - Math.abs(lugar.lat - p.declination), 0.05, `elevación ${fecha}`);
    const dAz = Math.abs(((p.azimuth - azEsperado + 540) % 360) - 180);
    cerca(dAz, 0, 0.5, `azimut al mediodía ${fecha}`);
  }
});

test('a la mañana el sol está al este y a la tarde al oeste, en los dos hemisferios', () => {
  for (const lugar of [BA, MADRID]) {
    const t = dia(lugar, '2026-09-01');
    const man = sunPosition(t.solarNoon - 3 * 3600000, lugar.lat, lugar.lon).azimuth;
    const tar = sunPosition(t.solarNoon + 3 * 3600000, lugar.lat, lugar.lon).azimuth;
    assert.ok(man > 0 && man < 180, `mañana al este: ${man}`);
    assert.ok(tar > 180 && tar < 360, `tarde al oeste: ${tar}`);
  }
});

test('salida y puesta: simétricas alrededor del mediodía, en el horizonte, y la duración del día cierra con cos H', () => {
  for (const [lugar, fecha] of [[BA, '2026-06-21'], [BA, '2026-12-21'], [MADRID, '2026-06-21'], [MADRID, '2026-02-14']]) {
    const t = dia(lugar, fecha);
    cerca((t.solarNoon - t.sunrise) / 60000, (t.sunset - t.solarNoon) / 60000, 1.5, `simetría ${fecha}`);
    cerca(sunPosition(t.sunrise, lugar.lat, lugar.lon).trueElevation, 90 - HORIZON_ZENITH, 0.05, `elevación en la salida ${fecha}`);
    cerca(sunPosition(t.sunset, lugar.lat, lugar.lon).trueElevation, 90 - HORIZON_ZENITH, 0.05, `elevación en la puesta ${fecha}`);
    const d = sunPosition(t.solarNoon, lugar.lat, lugar.lon).declination * RAD;
    const f = lugar.lat * RAD;
    const H = Math.acos(Math.cos(HORIZON_ZENITH * RAD) / (Math.cos(f) * Math.cos(d)) - Math.tan(f) * Math.tan(d)) / RAD;
    cerca(t.dayLength, (2 * H * 4), 2, `duración ${fecha}`);
  }
});

test('ecuador en el equinoccio: el sol pasa casi por el cenit', () => {
  const t = sunTimes(Date.UTC(2026, 2, 20), 0, 0);
  assert.ok(sunPosition(t.solarNoon, 0, 0).trueElevation > 89.5);
  cerca(t.dayLength, 727, 4, 'el día dura un poco más de 12 h por la refracción');
});

test('día y noche polar: sin salida ni puesta, sin NaN', () => {
  const verano = sunTimes(Date.UTC(2026, 5, 21), 78.2, 15.6);
  assert.equal(verano.polar, 'day'); assert.equal(verano.sunrise, null); assert.equal(verano.dayLength, 1440);
  const invierno = sunTimes(Date.UTC(2026, 11, 21), 78.2, 15.6);
  assert.equal(invierno.polar, 'night'); assert.equal(invierno.sunset, null); assert.equal(invierno.dayLength, 0);
  assert.ok(Number.isFinite(sunPosition(Date.UTC(2026, 11, 21, 12), 90, 0).elevation));
});

test('dirección en la escena: norte = -Z, este = +X, Y arriba; north la gira', () => {
  const a = (v, w) => v.forEach((x, i) => cerca(x, w[i], 1e-9, `componente ${i}`));
  a(sunDirection(0, 0), [0, 0, -1]);
  a(sunDirection(90, 0), [1, 0, 0]);
  a(sunDirection(180, 0), [0, 0, 1]);
  a(sunDirection(0, 90), [0, 1, 0]);
  a(sunDirection(0, 0, 90), [1, 0, 0]); // el norte de la casa apunta a +X
  const v = sunDirection(37, 21, 15);
  cerca(Math.hypot(...v), 1, 1e-12, 'unitario');
});

test('refracción: ~0,5° en el horizonte, nada en el cenit', () => {
  cerca(refraction(0), 0.48, 0.1, 'horizonte');
  assert.equal(refraction(89), 0);
});

test('lat/lon fuera de rango: error claro', () => {
  assert.throws(() => sunPosition(0, 91, 0), /latitud/);
  assert.throws(() => sunPosition(0, 0, 200), /longitud/);
});

test('zona horaria: IANA, horas fijas y cambio de horario (Madrid, 29/3/2026)', () => {
  assert.equal(offsetMinutes(Date.UTC(2026, 5, 1), BA.tz), -180);
  assert.equal(offsetMinutes(0, -3), -180);
  assert.equal(offsetMinutes(Date.UTC(2026, 2, 28, 12), MADRID.tz), 60);
  assert.equal(offsetMinutes(Date.UTC(2026, 2, 30, 12), MADRID.tz), 120);
  for (const [fecha, hora] of [['2026-03-29', '12:00'], ['2026-03-29', '01:30'], ['2026-10-25', '12:00'], ['2026-07-04', '18:45']]) {
    const ms = localToInstant(fecha, hora, MADRID.tz);
    const l = instantToLocal(ms, MADRID.tz);
    assert.deepEqual([l.date, l.time], [fecha, hora], `ida y vuelta ${fecha} ${hora}`);
  }
  assert.throws(() => offsetMinutes(0, 'Marte/Olympus'), /zona horaria desconocida/);
});
