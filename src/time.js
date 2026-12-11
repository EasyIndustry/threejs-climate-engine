// La hora: de la hora de reloj de un lugar (fecha + hora + zona horaria) al instante, y al revés.
// La zona va como un nombre IANA ('America/Argentina/Buenos_Aires') o un desfasaje fijo en horas
// (-3). Con un nombre IANA el desfasaje sale de Intl en cada instante, así los cambios de horario
// (DST) quedan bien.
//
// Puro: sin three ni DOM (Intl existe en Node y en el navegador).

/** @typedef {string | number} TimeZone  nombre IANA o desfasaje en horas respecto de UTC */

const MS_MIN = 60000;
/** @type {Map<string, Intl.DateTimeFormat>} */
const formatos = new Map();

/** La zona del sistema (la del navegador o la de Node). */
export const systemTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * El desfasaje de la zona en ese instante, en minutos (Buenos Aires: -180).
 * @param {number} ms instante (ms desde 1970, UTC) @param {TimeZone} tz
 */
export function offsetMinutes(ms, tz) {
  if (typeof tz === 'number') {
    if (!Number.isFinite(tz)) throw new TypeError('la zona horaria como número va en horas: -3');
    return tz * 60;
  }
  let f = formatos.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    } catch {
      throw new RangeError(`zona horaria desconocida: ${tz} (va un nombre IANA como 'America/Argentina/Buenos_Aires' o horas: -3)`);
    }
    formatos.set(tz, f);
  }
  /** @type {Record<string, number>} */
  const p = {};
  for (const { type, value } of f.formatToParts(new Date(ms))) if (type !== 'literal') p[type] = Number(value);
  const comoUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((comoUTC - Math.floor(ms / 1000) * 1000) / MS_MIN);
}

/**
 * 'HH:MM', 'HH:MM:SS' o un número de horas (18.5 = 18:30) → minutos del día.
 * @param {string | number} t
 */
export function parseTime(t) {
  if (typeof t === 'number') {
    if (!Number.isFinite(t)) throw new TypeError('la hora como número va en horas: 18.5');
    return t * 60;
  }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(String(t).trim());
  if (!m) throw new TypeError(`hora inválida: ${t} (va 'HH:MM' o un número de horas)`);
  return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 60 : 0);
}

/**
 * 'AAAA-MM-DD' → [año, mes (1-12), día].
 * @param {string} d @returns {[number, number, number]}
 */
export function parseDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d).trim());
  if (!m) throw new TypeError(`fecha inválida: ${d} (va 'AAAA-MM-DD')`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * La hora de reloj de un lugar → el instante (ms UTC). Dos pasadas, por si el desfasaje cambia
 * entre la estimación y el resultado (cerca de un cambio de horario).
 * @param {string} date 'AAAA-MM-DD' @param {string | number} time @param {TimeZone} tz
 */
export function localToInstant(date, time, tz) {
  const [y, mo, d] = parseDate(date);
  const pared = Date.UTC(y, mo - 1, d) + parseTime(time) * MS_MIN;
  let ms = pared - offsetMinutes(pared, tz) * MS_MIN;
  ms = pared - offsetMinutes(ms, tz) * MS_MIN;
  return ms;
}

/**
 * El instante → la hora de reloj del lugar: { date: 'AAAA-MM-DD', time: 'HH:MM', minutes, offset }.
 * @param {number} ms @param {TimeZone} tz
 */
export function instantToLocal(ms, tz) {
  const offset = offsetMinutes(ms, tz);
  const l = new Date(ms + offset * MS_MIN);
  const dos = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const minutes = l.getUTCHours() * 60 + l.getUTCMinutes() + l.getUTCSeconds() / 60;
  return {
    date: `${l.getUTCFullYear()}-${dos(l.getUTCMonth() + 1)}-${dos(l.getUTCDate())}`,
    time: `${dos(l.getUTCHours())}:${dos(l.getUTCMinutes())}`,
    minutes,
    offset,
  };
}
