// Lo que necesita un cielo físico a partir del clima: los parámetros de dispersión del modelo de
// Preetham (turbidez, Rayleigh, Mie) según la neblina y la nubosidad, la capa de nubes (cobertura,
// perfil de densidad por altura, distancia hasta la capa sobre una Tierra curva), cuándo se ven
// las estrellas, cuánto pesa el degradé nocturno, el mapeo dirección ↔ panorama de las nubes y
// las calidades. El adaptador `adapters/sky.js` lo usa en JS y repite las mismas cuentas en GLSL.
//
// Unidades: metros (la capa de nubes vive en metros, sea cual sea la unidad de la escena).
//
// Puro: sin three ni DOM.
import { smoothstep } from './light.js';

const clamp01 = (/** @type {number} */ x) => Math.min(1, Math.max(0, x));
const lerp = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ t) => a + (b - a) * t;

/** Radio de la Tierra, en metros. */
export const EARTH_RADIUS = 6371000;

/**
 * Los parámetros de dispersión del cielo de Preetham (los uniformes de `Sky.js` de three) según
 * la neblina y la nubosidad (0-1): aire limpio → cielo azul profundo con un sol chico y nítido;
 * neblina → turbidez alta, cielo lechoso y un halo grande alrededor del sol.
 * @param {{ haze?: number, clouds?: number }} [o]
 * @returns {{ turbidity: number, rayleigh: number, mieCoefficient: number, mieDirectionalG: number }}
 */
export function skyScattering({ haze = 0, clouds = 0 } = {}) {
  const h = clamp01(haze), c = clamp01(clouds);
  const turbia = clamp01(h + 0.35 * c);
  return {
    turbidity: lerp(2.2, 14, turbia),
    rayleigh: lerp(1.6, 0.7, clamp01(h * 1.2 + 0.5 * c)),
    mieCoefficient: lerp(0.0035, 0.025, turbia),
    mieDirectionalG: lerp(0.82, 0.7, h),
  };
}

/**
 * La cobertura de la capa de nubes: la nubosidad del clima (curvada) más un corrimiento (para que una app
 * pida más o menos nubes que las del clima), de 0 a 1.
 * @param {number} clouds @param {number} [offset]
 */
export function cloudCoverage(clouds, offset = 0) {
  // un poco por debajo de la nubosidad en el medio (la capa ya se ve más llena de lo que es: de
  // costado, los huecos se tapan), igual en los extremos
  return clamp01(clamp01(clouds) ** 1.3 + offset);
}

/**
 * Cuánta nube puede haber a una altura dentro de la capa (h de 0 = base a 1 = tope): sube rápido
 * desde la base (la base plana y oscura de un cúmulo) y se afina hacia arriba (las torres).
 * @param {number} h
 */
export function heightProfile(h) {
  if (h <= 0 || h >= 1) return 0;
  return smoothstep(0, 0.1, h) * smoothstep(1, 0.6, h);
}

/**
 * La distancia que recorre un rayo que sale desde la altura `from` (m) con `dirY` = seno de la
 * elevación hasta cruzar la altura `to` (m), sobre una Tierra curva (aproximación parabólica:
 * altura(t) = from + t·dirY + t²/2R, exacta a menos de un metro para nubes). Hacia arriba en el
 * horizonte (`dirY` 0) es finita: la curvatura la corta. Infinity si nunca la cruza.
 * @param {number} from @param {number} to @param {number} dirY @param {number} [R]
 */
export function layerDistance(from, to, dirY, R = EARTH_RADIUS) {
  const H = to - from;
  const disc = dirY * dirY + (2 * H) / R;
  if (disc < 0) return Infinity;
  if (H >= 0) return (2 * H) / (dirY + Math.sqrt(disc)) || 0; // forma estable (sin restar números grandes)
  if (dirY >= 0) return Infinity; // está arriba y mira hacia arriba: nunca baja
  return (2 * H) / (dirY - Math.sqrt(disc));
}

/**
 * Cuánto se ven las estrellas (0-1): aparecen con el sol entre -4° y -14° (crepúsculo náutico) y
 * se apagan con las nubes y la neblina.
 * @param {{ elevation: number, clouds?: number, haze?: number }} o
 */
export function starVisibility({ elevation, clouds = 0, haze = 0 }) {
  return (1 - smoothstep(-14, -4, elevation)) * (1 - 0.85 * clamp01(haze)) * (1 - 0.6 * clamp01(clouds));
}

/**
 * Cuánto pesa el degradé del clima (`state.sky`) sobre el cielo de Preetham (0-1): de noche (el
 * modelo se apaga con el sol bajo el horizonte) y con el cielo cubierto (el gris de las nubes).
 * @param {{ elevation: number, clouds?: number }} o
 */
export function gradientMix({ elevation, clouds = 0 }) {
  const noche = 1 - smoothstep(-9, -1.5, elevation);
  const cubierto = 0.85 * smoothstep(0.55, 1, clamp01(clouds));
  return Math.max(noche, cubierto);
}

/**
 * El panorama de las nubes (media esfera de arriba) → dirección: u da la vuelta en azimut
 * (u = 0,5 → +X), v sube del horizonte (0) al cenit (1) con dirY = v², así hay más filas cerca
 * del horizonte, donde las nubes se ven chicas.
 * @param {number} u @param {number} v @returns {[number, number, number]}
 */
export function panoramaDirection(u, v) {
  const y = clamp01(v) ** 2, r = Math.sqrt(1 - y * y), phi = (u - 0.5) * 2 * Math.PI;
  return [r * Math.cos(phi), y, r * Math.sin(phi)];
}

/** Dirección (normalizada) → [u, v] del panorama de las nubes (lo inverso de panoramaDirection). @param {ArrayLike<number>} d */
export function directionToPanorama(d) {
  return /** @type {[number, number]} */ ([Math.atan2(d[2], d[0]) / (2 * Math.PI) + 0.5, Math.sqrt(Math.max(0, d[1]))]);
}

/**
 * Las calidades de las nubes: pasos del raymarch, pasos hacia el sol (sombra propia) y tamaño
 * del panorama donde se calculan (se recalcula cuando cambia algo, en general cada cuadro si hay
 * viento; el domo lo lee a resolución completa).
 */
export const SKY_QUALITY = /** @type {const} */ ({
  baja: { steps: 24, lightSteps: 3, panorama: [512, 256], detail: false },
  media: { steps: 40, lightSteps: 4, panorama: [1024, 512], detail: true },
  alta: { steps: 64, lightSteps: 6, panorama: [1536, 768], detail: true },
});

/** @param {string} q @returns {(typeof SKY_QUALITY)[keyof typeof SKY_QUALITY]} */
export function skyQuality(q) {
  const v = /** @type {Record<string, any>} */ (SKY_QUALITY)[q];
  if (!v) throw new Error(`calidad desconocida: ${q} (van ${Object.keys(SKY_QUALITY).join(', ')})`);
  return v;
}

/**
 * El corrimiento del viento: una dirección en el plano [dx, dz] (se normaliza), una velocidad en
 * m/s y un tiempo en s → cuántos metros se movieron las nubes.
 * @param {ArrayLike<number>} dir @param {number} speed @param {number} seconds @returns {[number, number]}
 */
export function windOffset(dir, speed, seconds) {
  const l = Math.hypot(dir[0], dir[1]) || 1;
  return [(dir[0] / l) * speed * seconds, (dir[1] / l) * speed * seconds];
}
