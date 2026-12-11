// El clima en threejs-render-engine: pasa el estado del clima a un preset parcial del motor y lo
// aplica con motor.tweak(). Las intensidades del día (sol, ambiente, entorno) y la neblina base
// salen del preset que el motor tiene al enganchar, así el clima respeta el look que eligió la
// app; detach() lo deja como estaba.
//
// tweak() rehace el piso, el cielo y la niebla en cada llamada: para animar el reloj, attach()
// lo limita a maxFps aplicaciones por segundo (la última siempre se aplica).
//
// Puro: no importa three (habla con el motor por su API).

/** Las claves del preset del motor que toca el clima (ninguna más: tweak() no acepta otras). */
export const PRESET_KEYS = /** @type {const} */ (['background', 'sky', 'fog', 'exposure', 'environment', 'hemisphere', 'sun', 'render']);

/** @param {number} a @param {number} b @param {number} t */
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Los valores de pleno día con los que se escala el clima, sacados de un preset del motor.
 * @param {Record<string, any>} [preset]
 */
export function baseFromPreset(preset = {}) {
  return {
    sun: preset.sun?.intensity ?? 2.4,
    ambient: preset.hemisphere?.intensity ?? 0.9,
    environment: preset.environment?.intensity ?? 0.35,
    fog: { near: preset.fog?.near ?? 1.8, far: preset.fog?.far ?? 4.8 },
  };
}

/**
 * El estado del clima → un preset parcial para motor.tweak().
 * @param {import('../src/index.js').ClimateState} s
 * @param {Partial<ReturnType<typeof baseFromPreset>>} [base]
 */
export function toPreset(s, base = {}) {
  const b = { ...baseFromPreset(), ...base };
  return {
    background: s.sky.bottom,
    sky: { top: s.sky.top, bottom: s.sky.bottom },
    fog: { near: lerp(b.fog.near, 0.04, s.fog), far: lerp(b.fog.far, 0.6, s.fog) },
    exposure: s.exposure,
    environment: { intensity: b.environment * s.environment },
    hemisphere: { sky: s.ambient.sky, ground: s.ambient.ground, intensity: b.ambient * s.ambient.intensity },
    sun: { color: s.sun.color, intensity: b.sun * s.sun.intensity, direction: s.sun.direction },
    render: { sky: s.sky.top, ground: s.ambient.ground, environmentIntensity: s.environment },
  };
}

/**
 * Engancha un clima a un motor: aplica ahora y en cada cambio del clima (limitado a maxFps).
 * @param {{ preset: Record<string, any>, tweak: (o: Record<string, any>) => unknown, setPreset: (p: Record<string, any>) => unknown }} motor
 * @param {ReturnType<typeof import('../src/index.js').createClimate>} climate
 * @param {{ maxFps?: number, base?: Partial<ReturnType<typeof baseFromPreset>> }} [o]
 */
export function attach(motor, climate, { maxFps = 10, base } = {}) {
  const original = motor.preset;
  const escala = { ...baseFromPreset(original), ...base };
  let ultima = -Infinity;
  /** @type {ReturnType<typeof setTimeout> | null} */ let pendiente = null;
  let suelto = false;

  const aplicar = () => {
    pendiente = null;
    if (suelto) return;
    ultima = Date.now();
    motor.tweak(toPreset(climate.state(), escala));
  };
  const pedir = () => {
    if (suelto || pendiente) return;
    const espera = 1000 / maxFps - (Date.now() - ultima);
    if (espera <= 0) aplicar();
    else pendiente = setTimeout(aplicar, espera);
  };
  const sacar = climate.onChange(pedir);
  aplicar();

  return {
    /** Aplicar ya, sin esperar. */
    update() { if (pendiente) clearTimeout(pendiente); aplicar(); },
    /** Soltar el clima y volver al preset que tenía el motor al enganchar. */
    detach() {
      if (suelto) return;
      suelto = true;
      if (pendiente) clearTimeout(pendiente);
      sacar();
      motor.setPreset(original);
    },
  };
}
