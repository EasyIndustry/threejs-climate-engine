// La luz que sale del sol: color e intensidad del sol directo, colores del cielo, luz ambiente
// (cielo/suelo), cuánto pesa el entorno y la neblina, según la elevación del sol y la nubosidad.
// No es un modelo físico de cielo: es uno aproximado y barato, pensado para que se vea creíble y
// cambie suave, que es lo que necesita un visor.
//
// - El color del sol sale de la masa de aire (Kasten-Young) y una extinción por canal: blanco
//   arriba, anaranjado y rojo cerca del horizonte.
// - El cielo, de una paleta por elevación (noche, crepúsculo, salida, hora dorada, día) mezclada
//   en lineal; la nubosidad lo lleva a gris y la luz directa pasa a difusa.
// Todo devuelve colores como '#rrggbb' y escalares de 0 a 1 o intensidades relativas.
//
// Puro: sin three ni DOM.

const RAD = Math.PI / 180;

/** Extinción por canal (R, G, B) por masa de aire: Rayleigh + aerosoles, a ojo. */
export const EXTINCTION = /** @type {const} */ ([0.1, 0.16, 0.3]);

/**
 * La paleta del cielo por elevación del sol (grados). Cada parada: { top, bottom } (cenit y
 * horizonte). Son datos: una app la pisa con `light.sky.palette`.
 * @type {Array<{ elevation: number, top: string, bottom: string }>}
 */
export const SKY_PALETTE = [
  { elevation: -18, top: '#070b18', bottom: '#11172a' },
  { elevation: -8, top: '#162043', bottom: '#3a3f63' },
  { elevation: -3, top: '#2b3d72', bottom: '#c27a6a' },
  { elevation: 0, top: '#4a6aa6', bottom: '#eea47e' },
  { elevation: 5, top: '#5f8ccc', bottom: '#f3cfa6' },
  { elevation: 15, top: '#4f8ad8', bottom: '#cfe0ee' },
  { elevation: 45, top: '#3c7fdc', bottom: '#b9d5f0' },
];

/** El cielo cubierto (nubosidad 1) a pleno día; de noche se oscurece con la luz del día. */
export const OVERCAST = { top: '#a9afb8', bottom: '#cdd0d4' };

/** @param {number} x @param {number} a @param {number} b */
export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** @param {number} a @param {number} b @param {number} t */
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (/** @type {number} */ x) => Math.min(1, Math.max(0, x));

// ---------- color ----------
/** '#rrggbb' → [r, g, b] lineales (0-1). @param {string} hex */
export function hexToLinear(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new TypeError(`color inválido: ${hex} (va '#rrggbb')`);
  const n = parseInt(m[1], 16);
  return /** @type {[number, number, number]} */ ([(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }));
}
/** [r, g, b] lineales → '#rrggbb'. @param {ArrayLike<number>} c */
export function linearToHex(c) {
  const s = (/** @type {number} */ x) => { const v = clamp01(x); const g = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055; return Math.round(g * 255).toString(16).padStart(2, '0'); };
  return `#${s(c[0])}${s(c[1])}${s(c[2])}`;
}
/** Mezcla dos colores hex en lineal. @param {string} a @param {string} b @param {number} t */
export function mixHex(a, b, t) {
  const x = hexToLinear(a), y = hexToLinear(b);
  return linearToHex([lerp(x[0], y[0], t), lerp(x[1], y[1], t), lerp(x[2], y[2], t)]);
}
/** Escala el brillo de un color hex (en lineal). @param {string} a @param {number} k */
export function scaleHex(a, k) { return linearToHex(hexToLinear(a).map((v) => v * k)); }

// ---------- sol ----------
/** Masa de aire relativa (Kasten-Young 1989); muy grande en el horizonte, infinita debajo. @param {number} elevation */
export function airMass(elevation) {
  if (elevation <= -1) return Infinity;
  const h = Math.max(elevation, -0.9);
  return 1 / (Math.sin(h * RAD) + 0.50572 * (h + 6.07995) ** -1.6364);
}

/**
 * El sol directo: color (normalizado al canal más fuerte) e intensidad relativa (1 = sol arriba,
 * cielo despejado). Se apaga entre 2° y -1° de elevación.
 * @param {number} elevation @param {number} [clouds] 0-1
 */
export function sunLight(elevation, clouds = 0) {
  const m = airMass(elevation);
  if (!Number.isFinite(m)) return { color: '#ffffff', intensity: 0 };
  const t = EXTINCTION.map((k) => Math.exp(-k * m));
  const max = Math.max(...t);
  const color = linearToHex(t.map((v) => v / max));
  const transmision = t[1] / Math.exp(-EXTINCTION[1]); // verde ≈ luminancia, 1 con el sol arriba
  const nubes = 1 - 0.92 * clamp01(clouds) ** 1.3;
  const intensity = clamp01(transmision) * smoothstep(-1, 2, elevation) * nubes;
  return { color, intensity };
}

// ---------- cielo ----------
/**
 * Los colores del cielo para una elevación del sol: { top, bottom } (cenit, horizonte).
 * @param {number} elevation @param {number} [clouds] @param {typeof SKY_PALETTE} [palette]
 */
export function skyColors(elevation, clouds = 0, palette = SKY_PALETTE) {
  let top, bottom;
  if (elevation <= palette[0].elevation) ({ top, bottom } = palette[0]);
  else if (elevation >= palette[palette.length - 1].elevation) ({ top, bottom } = palette[palette.length - 1]);
  else {
    let i = 0;
    while (palette[i + 1].elevation < elevation) i++;
    const a = palette[i], b = palette[i + 1];
    const t = smoothstep(a.elevation, b.elevation, elevation);
    top = mixHex(a.top, b.top, t);
    bottom = mixHex(a.bottom, b.bottom, t);
  }
  const c = clamp01(clouds);
  if (c > 0) {
    const luz = daylight(elevation);
    const k = 0.04 + 0.96 * luz;
    top = mixHex(top, scaleHex(OVERCAST.top, k), c ** 0.8);
    bottom = mixHex(bottom, scaleHex(OVERCAST.bottom, k), c ** 0.8);
  }
  return { top, bottom };
}

/** Cuánta luz de día hay (0 noche cerrada, 1 día), con el crepúsculo náutico de transición. @param {number} elevation */
export function daylight(elevation) {
  return smoothstep(-12, 12, elevation);
}

/**
 * Todo lo que ilumina, para una elevación y una nubosidad.
 * @param {number} elevation @param {{ clouds?: number, haze?: number, palette?: typeof SKY_PALETTE }} [o]
 */
export function lighting(elevation, { clouds = 0, haze = 0, palette = SKY_PALETTE } = {}) {
  const c = clamp01(clouds);
  const sun = sunLight(elevation, c);
  const sky = skyColors(elevation, c, palette);
  const dia = daylight(elevation);
  // de noche queda un poco de luz (luna, cielo): 6 % del día, azulada
  const noche = 0.06;
  const ambientIntensity = lerp(noche, 1, dia) * (1 + 0.35 * c);
  const ambient = {
    sky: mixHex(sky.top, '#ffffff', 0.35 * dia),
    ground: mixHex(scaleHex('#8a8378', 0.15 + 0.85 * dia), sky.bottom, 0.15),
    intensity: ambientIntensity,
  };
  // la neblina: la que se pide más un poco con el cielo cubierto
  const fog = clamp01(clamp01(haze) + 0.25 * c);
  // la exposición sube de noche como un ojo que se acostumbra (a medias: la noche sigue oscura)
  const exposure = lerp(1.7, 1, smoothstep(-10, 8, elevation));
  return { sun, sky, ambient, environment: lerp(noche, 1, dia), fog, exposure, daylight: dia };
}
