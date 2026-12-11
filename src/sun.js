// El sol: dónde está visto desde un lugar de la Tierra en un instante, con el algoritmo de la
// NOAA (Meeus simplificado; error de ~0,01° en la posición y de ~1 min en salida y puesta, entre
// 1800 y 2100). También la salida, la puesta y el mediodía solar de un día.
//
// Convenciones: ángulos en grados. Latitud positiva al norte, longitud positiva al este.
// Azimut desde el norte, en sentido horario (90 = este, 180 = sur, 270 = oeste). Elevación sobre
// el horizonte, con la refracción de la atmósfera (la que se ve, no la geométrica).
//
// Puro: sin three ni DOM.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const MS_DIA = 86400000;
const sin = (/** @type {number} */ g) => Math.sin(g * RAD);
const cos = (/** @type {number} */ g) => Math.cos(g * RAD);
const mod = (/** @type {number} */ a, /** @type {number} */ n) => ((a % n) + n) % n;

/** El ángulo cenital de salida y puesta: 90° + 0,833° (refracción en el horizonte + radio del sol). */
export const HORIZON_ZENITH = 90.833;

/**
 * Lo que depende solo del instante: declinación y ecuación del tiempo.
 * @param {number} ms instante (ms UTC) @returns {{ declination: number, eqTime: number }} eqTime en minutos
 */
export function solarCoordinates(ms) {
  const jd = ms / MS_DIA + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = mod(280.46646 + T * (36000.76983 + T * 0.0003032), 360);
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * cos(omega);
  const declination = Math.asin(sin(eps) * sin(lambda)) * DEG;
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqTime = 4 * DEG * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0) - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
  return { declination, eqTime };
}

/**
 * La refracción de la atmósfera para una elevación geométrica (grados que se suman). La de la NOAA.
 * @param {number} h elevación geométrica en grados
 */
export function refraction(h) {
  if (h > 85) return 0;
  const t = Math.tan(h * RAD);
  let seg;
  if (h > 5) seg = 58.1 / t - 0.07 / t ** 3 + 0.000086 / t ** 5;
  else if (h > -0.575) seg = 1735 + h * (-518.2 + h * (103.4 + h * (-12.79 + h * 0.711)));
  else seg = -20.772 / t;
  return seg / 3600;
}

/**
 * @typedef {{ azimuth: number, elevation: number, trueElevation: number, declination: number, hourAngle: number, eqTime: number }} SunPosition
 */

/**
 * Dónde está el sol visto desde (lat, lon) en ese instante.
 * @param {number} ms instante (ms UTC) @param {number} lat @param {number} lon @returns {SunPosition}
 */
export function sunPosition(ms, lat, lon) {
  validarLugar(lat, lon);
  const { declination, eqTime } = solarCoordinates(ms);
  const minUTC = mod(ms, MS_DIA) / 60000;
  const tst = mod(minUTC + eqTime + 4 * lon, 1440);
  let hourAngle = tst / 4 - 180;
  if (hourAngle < -180) hourAngle += 360;
  const cz = sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hourAngle);
  const zenith = Math.acos(Math.min(1, Math.max(-1, cz))) * DEG;
  const trueElevation = 90 - zenith;
  // desde el sur hacia el oeste, y +180 para que sea desde el norte en sentido horario
  const az = Math.atan2(sin(hourAngle), cos(hourAngle) * sin(lat) - Math.tan(declination * RAD) * cos(lat)) * DEG + 180;
  return { azimuth: mod(az, 360), elevation: trueElevation + refraction(trueElevation), trueElevation, declination, hourAngle, eqTime };
}

/**
 * Salida, mediodía solar y puesta del día que contiene `dayStartMs` (el comienzo del día, en ms
 * UTC; para un día local, el instante de su 00:00). Devuelve instantes en ms UTC. Con día o noche
 * polar, sunrise y sunset son null y `polar` dice cuál: 'day' | 'night'.
 * @param {number} dayStartMs @param {number} lat @param {number} lon
 * @returns {{ sunrise: number | null, solarNoon: number, sunset: number | null, polar: 'day' | 'night' | null, dayLength: number }} dayLength en minutos
 */
export function sunTimes(dayStartMs, lat, lon) {
  validarLugar(lat, lon);
  // el mediodía solar más cercano a la mitad de ese día
  const medio = dayStartMs + MS_DIA / 2;
  const mediodia = (/** @type {number} */ aprox) => {
    const base = Math.floor(aprox / MS_DIA) * MS_DIA;
    let t = base + (720 - 4 * lon - solarCoordinates(aprox).eqTime) * 60000;
    if (t - aprox > MS_DIA / 2) t -= MS_DIA;
    if (aprox - t > MS_DIA / 2) t += MS_DIA;
    return t;
  };
  let solarNoon = mediodia(medio);
  solarNoon = mediodia(solarNoon);

  /** @param {number} signo -1 salida, +1 puesta @returns {number | null | 'day' | 'night'} */
  const evento = (signo) => {
    let t = solarNoon;
    for (let i = 0; i < 3; i++) {
      const { declination, eqTime } = solarCoordinates(t);
      const cosH = cos(HORIZON_ZENITH) / (cos(lat) * cos(declination)) - Math.tan(lat * RAD) * Math.tan(declination * RAD);
      if (cosH > 1) return 'night';
      if (cosH < -1) return 'day';
      const H = Math.acos(cosH) * DEG;
      const noon = Math.floor(t / MS_DIA) * MS_DIA + (720 - 4 * lon - eqTime) * 60000;
      // el mediodía de ese mismo día solar (no el del día UTC de al lado)
      const n = noon + Math.round((solarNoon - noon) / MS_DIA) * MS_DIA;
      t = n + signo * H * 4 * 60000;
    }
    return t;
  };
  const sr = evento(-1);
  const ss = evento(+1);
  const polar = typeof sr === 'string' ? sr : typeof ss === 'string' ? ss : null;
  const sunrise = typeof sr === 'number' ? sr : null;
  const sunset = typeof ss === 'number' ? ss : null;
  const dayLength = polar === 'day' ? 1440 : polar === 'night' ? 0 : (/** @type {number} */ (sunset) - /** @type {number} */ (sunrise)) / 60000;
  return { sunrise, solarNoon, sunset, polar, dayLength };
}

/**
 * El vector unitario hacia el sol en una escena con Y arriba. `north` es hacia dónde queda el
 * norte en la escena: el ángulo en grados desde -Z, girando hacia +X (visto desde arriba, en
 * sentido horario). Con north = 0: norte = -Z, este = +X, sur = +Z, oeste = -X.
 * @param {number} azimuth @param {number} elevation @param {number} [north] @returns {[number, number, number]}
 */
export function sunDirection(azimuth, elevation, north = 0) {
  const a = azimuth + north;
  const c = cos(elevation);
  return [c * sin(a), sin(elevation), -c * cos(a)];
}

/**
 * El recorrido del sol en un día: una muestra cada `stepMinutes`, desde dayStartMs.
 * @param {number} dayStartMs @param {number} lat @param {number} lon @param {number} [stepMinutes]
 * @returns {Array<{ ms: number, azimuth: number, elevation: number }>}
 */
export function sunPath(dayStartMs, lat, lon, stepMinutes = 15) {
  if (!(stepMinutes > 0)) throw new RangeError('stepMinutes va > 0');
  const out = [];
  for (let m = 0; m <= 1440; m += stepMinutes) {
    const ms = dayStartMs + m * 60000;
    const p = sunPosition(ms, lat, lon);
    out.push({ ms, azimuth: p.azimuth, elevation: p.elevation });
  }
  return out;
}

/** @param {number} lat @param {number} lon */
function validarLugar(lat, lon) {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new RangeError(`latitud fuera de rango: ${lat} (va de -90 a 90, positiva al norte)`);
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new RangeError(`longitud fuera de rango: ${lon} (va de -180 a 180, positiva al este)`);
}
