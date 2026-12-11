// threejs-climate-engine: el clima de una escena como datos. Un lugar (latitud, longitud, zona
// horaria, hacia dónde queda el norte en la escena), un momento (fecha y hora de reloj del
// lugar) y el tiempo (nubosidad, neblina) → dónde está el sol y cómo ilumina: dirección, color e
// intensidad del sol, colores del cielo, luz ambiente, entorno, neblina y exposición.
//
// No toca three ni la escena: devuelve valores planos. Un adaptador los aplica (el de
// threejs-render-engine está en adapters/render-engine.js; con three pelado son cuatro líneas).
//
// Puro: sin three ni DOM.
import { instantToLocal, localToInstant, systemTimeZone } from './time.js';
import { sunDirection, sunPath, sunPosition, sunTimes } from './sun.js';
import { lighting, SKY_PALETTE } from './light.js';

export * from './sun.js';
export * from './light.js';
export * from './time.js';
export * from './atmosphere.js';
export * from './noise.js';

/** Los climas que trae: datos { clouds, haze } de 0 a 1. Una app agrega los suyos con defineWeather. */
export const WEATHER = /** @type {Record<string, { clouds: number, haze: number }>} */ ({
  clear: { clouds: 0, haze: 0 },
  partly: { clouds: 0.3, haze: 0.05 },
  cloudy: { clouds: 0.7, haze: 0.12 },
  overcast: { clouds: 1, haze: 0.2 },
  fog: { clouds: 0.8, haze: 0.85 },
});

/** Registra un clima con nombre. @param {string} name @param {{ clouds?: number, haze?: number }} w */
export function defineWeather(name, w) {
  if (typeof name !== 'string' || !name) throw new TypeError('el clima necesita un nombre');
  WEATHER[name] = { clouds: unidad(w.clouds ?? 0, 'clouds'), haze: unidad(w.haze ?? 0, 'haze') };
  return WEATHER[name];
}

/** La elevación mínima de la dirección del sol que se entrega: una luz desde debajo del piso ilumina desde abajo. */
export const MIN_DIRECTION_ELEVATION = 1;

/**
 * @typedef {{
 *   lat: number, lon: number, timezone: import('./time.js').TimeZone, north: number,
 *   instant: number, clouds: number, haze: number, weather: string | null,
 *   palette: typeof SKY_PALETTE,
 * }} ClimateConfig
 */

/**
 * @typedef {{
 *   instant: string, local: { date: string, time: string, offset: number },
 *   sun: { azimuth: number, elevation: number, above: boolean, direction: [number, number, number], trueDirection: [number, number, number], color: string, intensity: number },
 *   sky: { top: string, bottom: string },
 *   ambient: { sky: string, ground: string, intensity: number },
 *   environment: number, fog: number, exposure: number, daylight: number,
 *   clouds: number, haze: number, weather: string | null,
 * }} ClimateState
 */

const CLAVES = ['lat', 'lon', 'timezone', 'north', 'date', 'time', 'instant', 'weather', 'clouds', 'haze', 'palette'];

/**
 * Crea un clima. Todo es opcional: por defecto, Buenos Aires, ahora, despejado, norte = -Z.
 * @param {Partial<{ lat: number, lon: number, timezone: import('./time.js').TimeZone, north: number, date: string, time: string | number, instant: number | string | Date, weather: string, clouds: number, haze: number, palette: typeof SKY_PALETTE }>} [opciones]
 */
export function createClimate(opciones = {}) {
  /** @type {ClimateConfig} */
  const C = { lat: -34.6037, lon: -58.3816, timezone: systemTimeZone(), north: 0, instant: Date.now(), clouds: 0, haze: 0, weather: 'clear', palette: SKY_PALETTE };
  /** @type {Set<(s: ClimateState) => void>} */
  const avisos = new Set();
  /** @type {ClimateState | null} */ let cache = null;

  function aplicar(/** @type {Record<string, any>} */ o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new TypeError('set() va con un objeto: { lat, lon, timezone, north, date, time, weather, clouds, haze }');
    for (const k of Object.keys(o)) if (!CLAVES.includes(k)) throw new Error(`clave desconocida: ${k} (van ${CLAVES.join(', ')})`);
    const n = { ...C };
    if (o.lat !== undefined) n.lat = numero(o.lat, 'lat');
    if (o.lon !== undefined) n.lon = numero(o.lon, 'lon');
    if (o.north !== undefined) n.north = numero(o.north, 'north');
    if (o.palette !== undefined) n.palette = paleta(o.palette);
    if (o.timezone !== undefined) {
      const local = instantToLocal(n.instant, n.timezone); // se mantiene la hora de reloj al cambiar de zona
      n.timezone = o.timezone;
      n.instant = localToInstant(local.date, local.minutes / 60, n.timezone);
    }
    if (o.instant !== undefined) n.instant = instante(o.instant);
    if (o.date !== undefined || o.time !== undefined) {
      const local = instantToLocal(n.instant, n.timezone);
      n.instant = localToInstant(o.date ?? local.date, o.time ?? local.minutes / 60, n.timezone);
    }
    if (o.weather !== undefined) {
      const w = WEATHER[o.weather];
      if (!w) throw new Error(`clima desconocido: ${o.weather} (van ${Object.keys(WEATHER).join(', ')})`);
      n.weather = o.weather; n.clouds = w.clouds; n.haze = w.haze;
    }
    if (o.clouds !== undefined) { n.clouds = unidad(o.clouds, 'clouds'); n.weather = null; }
    if (o.haze !== undefined) { n.haze = unidad(o.haze, 'haze'); n.weather = null; }
    sunPosition(n.instant, n.lat, n.lon); // valida lat/lon antes de guardar
    Object.assign(C, n);
    cache = null;
  }

  /** @returns {ClimateState} */
  function calcular() {
    const p = sunPosition(C.instant, C.lat, C.lon);
    const L = lighting(p.elevation, { clouds: C.clouds, haze: C.haze, palette: C.palette });
    const local = instantToLocal(C.instant, C.timezone);
    return {
      instant: new Date(C.instant).toISOString(),
      local: { date: local.date, time: local.time, offset: local.offset },
      sun: {
        azimuth: p.azimuth,
        elevation: p.elevation,
        above: p.elevation > -0.833,
        direction: sunDirection(p.azimuth, Math.max(p.elevation, MIN_DIRECTION_ELEVATION), C.north),
        trueDirection: sunDirection(p.azimuth, p.elevation, C.north),
        color: L.sun.color,
        intensity: L.sun.intensity,
      },
      sky: L.sky,
      ambient: L.ambient,
      environment: L.environment,
      fog: L.fog,
      exposure: L.exposure,
      daylight: L.daylight,
      clouds: C.clouds,
      haze: C.haze,
      weather: C.weather,
    };
  }

  function avisar() { const s = climate.state(); for (const fn of avisos) fn(s); }
  /** El comienzo (00:00 local) del día local actual, en ms UTC. */
  const inicioDelDia = () => localToInstant(instantToLocal(C.instant, C.timezone).date, 0, C.timezone);
  const hora = (/** @type {number | null} */ ms) => (ms === null ? null : instantToLocal(ms, C.timezone).time);

  const climate = {
    /** Cambia el lugar, el momento o el tiempo; lo que no se pasa queda. Avisa a onChange. */
    set(/** @type {Record<string, any>} */ o) { aplicar(o); avisar(); return climate; },
    /** La configuración: { lat, lon, timezone, north, date, time, instant, weather, clouds, haze }. */
    get() {
      const l = instantToLocal(C.instant, C.timezone);
      return { lat: C.lat, lon: C.lon, timezone: C.timezone, north: C.north, date: l.date, time: l.time, instant: new Date(C.instant).toISOString(), weather: C.weather, clouds: C.clouds, haze: C.haze };
    },
    /** Lo que ilumina ahora (una copia): sol, cielo, ambiente, entorno, neblina, exposición. */
    state() { cache ??= calcular(); return structuredClone(cache); },
    /** Corre el reloj unos minutos (negativo: para atrás). */
    advance(/** @type {number} */ minutes) { climate.set({ instant: C.instant + numero(minutes, 'minutes') * 60000 }); return climate; },
    /** Salida, mediodía solar y puesta del día local actual, en hora del lugar ('HH:MM'), y la duración del día en minutos. */
    times() {
      const t = sunTimes(inicioDelDia(), C.lat, C.lon);
      return { sunrise: hora(t.sunrise), solarNoon: hora(t.solarNoon), sunset: hora(t.sunset), polar: t.polar, dayLength: Math.round(t.dayLength), ms: t };
    },
    /** El recorrido del sol en el día local actual: [{ time, azimuth, elevation, direction }] cada stepMinutes. */
    path(stepMinutes = 15) {
      return sunPath(inicioDelDia(), C.lat, C.lon, stepMinutes).map((p) => ({ time: hora(p.ms), azimuth: p.azimuth, elevation: p.elevation, direction: sunDirection(p.azimuth, p.elevation, C.north) }));
    },
    /** Algo que corre cuando cambia el clima, con el estado nuevo; devuelve cómo sacarlo. */
    onChange(/** @type {(s: ClimateState) => void} */ fn) {
      if (typeof fn !== 'function') throw new TypeError('onChange va con una función');
      avisos.add(fn); return () => avisos.delete(fn);
    },
    /** Los climas con nombre que hay. */
    get WEATHER() { return structuredClone(WEATHER); },
    help() {
      const t = [
        ['set({ lat, lon, timezone, north, date, time, instant, weather, clouds, haze })', "cambiar el lugar, el momento o el tiempo: date 'AAAA-MM-DD', time 'HH:MM' o horas; north: hacia dónde queda el norte (grados desde -Z hacia +X)"],
        ['get()', 'la configuración actual'],
        ['state()', 'lo que ilumina: sun { azimuth, elevation, direction, color, intensity }, sky { top, bottom }, ambient, environment, fog, exposure'],
        ['advance(minutes)', 'correr el reloj'],
        ['times()', 'salida, mediodía solar y puesta del día, en hora del lugar'],
        ['path(stepMinutes?)', 'el recorrido del sol en el día'],
        ['onChange(fn)', 'avisa cuando cambia; devuelve cómo sacarlo'],
        ['WEATHER', `los climas: ${Object.keys(WEATHER).join(', ')}`],
      ];
      console.log(t.map(([a, b]) => `${a}\n    ${b}`).join('\n'));
      return t;
    },
  };
  aplicar(opciones);
  return climate;
}

/** @param {unknown} v @param {string} nombre */
function numero(v, nombre) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${nombre} va un número`);
  return v;
}
/** @param {unknown} v @param {string} nombre */
function unidad(v, nombre) {
  const n = numero(v, nombre);
  if (n < 0 || n > 1) throw new RangeError(`${nombre} va de 0 a 1`);
  return n;
}
/** @param {unknown} v */
function instante(v) {
  const ms = v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : v;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new TypeError('instant va un Date, ms o un ISO');
  return ms;
}
/** @param {unknown} p */
function paleta(p) {
  if (!Array.isArray(p) || p.length < 2) throw new TypeError('palette va una lista de { elevation, top, bottom } (al menos 2)');
  for (let i = 1; i < p.length; i++) if (!(p[i].elevation > p[i - 1].elevation)) throw new RangeError('palette va ordenada por elevation, de menor a mayor');
  return structuredClone(p);
}
