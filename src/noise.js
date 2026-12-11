// Ruido 3D que se repite (tileable) para las nubes: Perlin (gradientes) y Worley (celdas), y la
// mezcla Perlin-Worley de las nubes de Horizon Zero Dawn (Schneider, "The real-time volumetric
// cloudscapes of Horizon Zero Dawn", SIGGRAPH 2015). Se calcula una vez en JS y va a una textura
// 3D: el shader solo la lee (mucho más barato que calcular ruido por muestra).
//
// Todo se repite con período `period` en los tres ejes: f(x) === f(x + period), así la textura
// se puede repetir sin costura.
//
// Puro: sin three ni DOM.

/** Un generador de números al azar con semilla (mulberry32): mismo `seed`, misma secuencia. @param {number} seed */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mod = (/** @type {number} */ a, /** @type {number} */ n) => ((a % n) + n) % n;
const fade = (/** @type {number} */ t) => t * t * t * (t * (t * 6 - 15) + 10);

/**
 * Ruido Perlin 3D que se repite cada `period` (entero) en cada eje. Devuelve una función
 * (x, y, z) → aprox. -1..1. Las coordenadas van en celdas de la red.
 * @param {number} period @param {number} [seed]
 */
export function perlin3(period, seed = 1) {
  const P = Math.max(1, Math.round(period));
  const r = rng(seed);
  const n = P * P * P;
  const g = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    // gradiente al azar en la esfera
    const z = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - z * z);
    g[i * 3] = s * Math.cos(a); g[i * 3 + 1] = s * Math.sin(a); g[i * 3 + 2] = z;
  }
  const dot = (/** @type {number} */ ix, /** @type {number} */ iy, /** @type {number} */ iz, /** @type {number} */ dx, /** @type {number} */ dy, /** @type {number} */ dz) => {
    const k = (mod(ix, P) + P * (mod(iy, P) + P * mod(iz, P))) * 3;
    return g[k] * dx + g[k + 1] * dy + g[k + 2] * dz;
  };
  const lerp = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ t) => a + (b - a) * t;
  return (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const u = fade(fx), v = fade(fy), w = fade(fz);
    const x00 = lerp(dot(ix, iy, iz, fx, fy, fz), dot(ix + 1, iy, iz, fx - 1, fy, fz), u);
    const x10 = lerp(dot(ix, iy + 1, iz, fx, fy - 1, fz), dot(ix + 1, iy + 1, iz, fx - 1, fy - 1, fz), u);
    const x01 = lerp(dot(ix, iy, iz + 1, fx, fy, fz - 1), dot(ix + 1, iy, iz + 1, fx - 1, fy, fz - 1), u);
    const x11 = lerp(dot(ix, iy + 1, iz + 1, fx, fy - 1, fz - 1), dot(ix + 1, iy + 1, iz + 1, fx - 1, fy - 1, fz - 1), u);
    return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * 1.15;
  };
}

/**
 * Ruido Worley (celular) 3D que se repite cada `cells` celdas: 1 en el centro de cada celda, 0
 * lejos (1 − distancia al punto más cercano, en celdas). Coordenadas en celdas.
 * @param {number} cells @param {number} [seed]
 */
export function worley3(cells, seed = 1) {
  const C = Math.max(1, Math.round(cells));
  const r = rng(seed);
  const pts = new Float32Array(C * C * C * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = r();
  return (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let d2 = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx, cy = iy + dy, cz = iz + dz;
      const k = (mod(cx, C) + C * (mod(cy, C) + C * mod(cz, C))) * 3;
      const px = cx + pts[k] - x, py = cy + pts[k + 1] - y, pz = cz + pts[k + 2] - z;
      const d = px * px + py * py + pz * pz;
      if (d < d2) d2 = d;
    }
    return Math.max(0, 1 - Math.sqrt(d2));
  };
}

/** remap de Schneider: lleva v de [a, b] a [c, d] (sin recortar). */
export const remap = (/** @type {number} */ v, /** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c, /** @type {number} */ d) => c + ((v - a) / (b - a)) * (d - c);

/**
 * Las texturas de ruido de las nubes, como bytes (un canal, 0-255) de cubos de `size³`:
 * - `shape`: Perlin-Worley (la forma grande: masas redondeadas con huecos),
 * - `detail`: Worley en tres octavas (erosiona los bordes en volutas).
 * Ambas van normalizadas (de 0 a 255) y se repiten sin costura. 64³ + 32³ tarda unos 100-300 ms en un equipo de escritorio.
 * @param {{ size?: number, detailSize?: number, seed?: number }} [o]
 */
export function cloudNoise({ size = 64, detailSize = 32, seed = 7 } = {}) {
  const shapeF = new Float32Array(size ** 3);
  const p1 = perlin3(4, seed), p2 = perlin3(8, seed + 1), p3 = perlin3(16, seed + 2);
  const w1 = worley3(4, seed + 3), w2 = worley3(8, seed + 4), w3 = worley3(16, seed + 5);
  let i = 0;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, w = z / size;
    const per = 0.5 + 0.5 * (p1(u * 4, v * 4, w * 4) * 0.6 + p2(u * 8, v * 8, w * 8) * 0.3 + p3(u * 16, v * 16, w * 16) * 0.1);
    const wor = w1(u * 4, v * 4, w * 4) * 0.625 + w2(u * 8, v * 8, w * 8) * 0.25 + w3(u * 16, v * 16, w * 16) * 0.125;
    const pw = remap(Math.min(1, Math.max(0, per)), wor - 1, 1, 0, 1);
    shapeF[i++] = pw;
  }
  const detailF = new Float32Array(detailSize ** 3);
  const d1 = worley3(4, seed + 6), d2 = worley3(8, seed + 7), d3 = worley3(16, seed + 8);
  i = 0;
  for (let z = 0; z < detailSize; z++) for (let y = 0; y < detailSize; y++) for (let x = 0; x < detailSize; x++) {
    const u = x / detailSize, v = y / detailSize, w = z / detailSize;
    const wor = d1(u * 4, v * 4, w * 4) * 0.625 + d2(u * 8, v * 8, w * 8) * 0.25 + d3(u * 16, v * 16, w * 16) * 0.125;
    detailF[i++] = wor;
  }
  return { size, detailSize, shape: toBytes(shapeF), detail: toBytes(detailF) };
}

/** Normaliza a 0-255 (el mínimo va a 0 y el máximo a 255). @param {Float32Array} f */
function toBytes(f) {
  let mn = Infinity, mx = -Infinity;
  for (const v of f) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const k = mx > mn ? 255 / (mx - mn) : 0;
  const out = new Uint8Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.round((f[i] - mn) * k);
  return out;
}
