// Un cielo de verdad para three: un domo con el cielo físico de Preetham (cambia de color con el
// sol, con disco solar), noche con degradé y estrellas, y nubes volumétricas (raymarching sobre
// ruido 3D) que siguen la nubosidad del clima, se mueven con el viento y toman el color del sol.
//
//   const cielo = createSky({ THREE, quality: 'media' });
//   scene.add(cielo.group);
//   cielo.attach(clima);                 // sigue al clima (onChange)
//   renderer.setAnimationLoop((t) => { cielo.tick(dt); renderer.render(scene, camera); });
//
// Cómo se dibuja:
// - El domo es una esfera vista de adentro, centrada en la cámara (el vertex shader le saca la
//   traslación) y empujada al fondo (z = w): no tapa nada, no escribe profundidad, la niebla no
//   lo toca y `radius` no importa (no lo recorta el `far` de la cámara).
// - Las nubes se calculan en un panorama de la media esfera de arriba (un render target chico,
//   según la calidad) y el domo lo lee a resolución completa. El panorama se recalcula solo
//   cuando algo cambia (sol, clima, viento): con viento, una vez por cuadro (o `cloudFps`).
//   Se recalcula desde el onBeforeRender del domo (como el Reflector de three), así funciona
//   dentro de cualquier motor sin que la app llame a nada más.
// - Colores en lineal; al final, los chunks de tonemapping y espacio de color de three: dibujado
//   a la pantalla toma el tone mapping del renderer como cualquier material; dentro de un
//   EffectComposer sale en lineal HDR y lo tonemapea su OutputPass.
//
// El cielo de Preetham es un port del shader de `examples/jsm/objects/Sky.js` de three.js (MIT,
// © three.js authors; basado en "A Practical Analytic Model for Daylight", Preetham, Shirley y
// Smits 1999, y en el port de Simon Wallner y zz85). Las nubes siguen a Schneider, "The real-time
// volumetric cloudscapes of Horizon Zero Dawn" (SIGGRAPH 2015) y a Hillaire, "Physically based
// sky, atmosphere and cloud rendering in Frostbite" (2016): Perlin-Worley, perfil por altura,
// Beer-Lambert con integración por paso, Henyey-Greenstein de dos lóbulos.
//
// Para threejs-render-engine: el domo lleva userData.noEdge / noAO / noRender (fuera de aristas,
// oclusión ambiental y render final; el path tracer no entiende ShaderMaterial y el render final
// sigue usando el degradé `preset.render.sky/ground` que pone adapters/render-engine.js).
//
// Recibe THREE por parámetro (no lo importa): sirve con el three que use la app.
import { cloudNoise } from '../src/noise.js';
import { cloudCoverage, gradientMix, skyQuality, skyScattering, starVisibility, windOffset, EARTH_RADIUS } from '../src/atmosphere.js';

/**
 * @typedef {{
 *   wind: [number, number], windSpeed: number, cloudBase: number, cloudTop: number,
 *   density: number, coverageOffset: number, stars: boolean, quality: 'baja' | 'media' | 'alta',
 *   cloudFps: number, cloudScale: number, sunGain: number, skyGain: number, saturation: number, horizonBlend: number,
 *   fogDistance: number,
 * }} SkySettings
 * - wind: dirección del viento en el plano [dx, dz] (hacia dónde va); windSpeed en m/s.
 * - cloudBase / cloudTop: alturas de la capa de nubes, en metros.
 * - density: multiplica la densidad (1 = cúmulos normales; 2-3, más opacas y oscuras abajo).
 * - coverageOffset: se suma a clima.clouds (-1 a 1) para pedir más o menos nubes.
 * - stars: estrellas de noche. quality: 'baja' | 'media' | 'alta'.
 * - cloudFps: cada cuánto se recalculan las nubes con viento (0 = cada cuadro).
 * - cloudScale: tamaño de las nubes (metros que ocupa el ruido grande; 1 por defecto = 9 km).
 * - sunGain / skyGain: brillo del sol sobre las nubes y del cielo. saturation: saturación del cielo de
 *   Preetham (su gamma lo lava; 1 = como Sky.js).
 * - horizonBlend: cuánto se lleva el horizonte al color de la niebla (state.sky.bottom), 0-1.
 * - fogDistance: distancia (m) a la que las nubes se pierden en la bruma del horizonte.
 */

const DEFAULTS = /** @type {SkySettings} */ ({
  wind: [1, 0.35], windSpeed: 12, cloudBase: 1400, cloudTop: 3600, density: 1, coverageOffset: 0,
  stars: true, quality: 'media', cloudFps: 0, cloudScale: 1, sunGain: 1, skyGain: 1, saturation: 1.6, horizonBlend: 0.65,
  fogDistance: 26000,
});

const COMUN = /* glsl */ `
  #define PI 3.141592653589793
  vec2 dirToPano(vec3 d) { return vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, sqrt(max(d.y, 0.0))); }
  vec3 panoToDir(vec2 uv) {
    float y = uv.y * uv.y; float r = sqrt(max(0.0, 1.0 - y * y)); float phi = (uv.x - 0.5) * 2.0 * PI;
    return vec3(r * cos(phi), y, r * sin(phi));
  }
  float hgPhase(float c, float g) { float g2 = g * g; return 0.07957747 * (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); }
  float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
`;

// ---------- nubes (al panorama) ----------
const NUBES_VS = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const NUBES_FS = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  uniform sampler3D uShape;
  uniform sampler3D uDetail;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbTop;
  uniform vec3 uAmbBottom;
  uniform vec3 uHorizon;
  uniform float uCoverage;
  uniform float uDensity;
  uniform float uBase;
  uniform float uTop;
  uniform float uTime;
  uniform vec2 uWind;
  uniform float uScale;
  uniform float uFogDist;
  varying vec2 vUv;
  ${COMUN}
  const float R = ${EARTH_RADIUS.toFixed(1)};

  // distancia hasta la altura H (m) desde el piso, Tierra curva (ver layerDistance en src/atmosphere.js)
  float hastaAltura(float H, float dy) { return 2.0 * H / (dy + sqrt(dy * dy + 2.0 * H / R)); }
  float perfil(float h) { return smoothstep(0.0, 0.1, h) * smoothstep(1.0, 0.6, h); }
  float remap(float v, float a, float b, float c, float d) { return c + (v - a) / (b - a) * (d - c); }

  // densidad en p (m, relativo a la cámara); h = altura en la capa (0-1)
  float densidad(vec3 p, float h, bool detalle) {
    vec3 q = p; q.xz += uWind;
    float escala = 9000.0 * uScale;
    // el "mapa del tiempo": una variación grande de la cobertura, para que se agrupen
    float mapa = texture(uShape, vec3(q.xz / (escala * 5.0), 0.31)).r;
    float cov = clamp(uCoverage + (mapa - 0.55) * 0.55 * (1.0 - uCoverage * uCoverage), 0.0, 1.0) * smoothstep(0.0, 0.04, uCoverage);
    float forma = texture(uShape, q / escala * vec3(1.0, 2.2, 1.0)).r;
    float base = remap(forma * perfil(h), 1.0 - cov, 1.0, 0.0, 1.0) * cov;
    // con el cielo cubierto, la capa se cierra
    base = max(base, perfil(h) * smoothstep(0.82, 1.0, uCoverage) * (0.35 + 0.4 * forma));
    if (base <= 0.0) return 0.0;
    #if DETAIL
    if (detalle) {
      float d = texture(uDetail, q / (escala * 0.16) + vec3(0.0, uTime * 0.004, 0.0)).r;
      float erosion = mix(d, 1.0 - d, clamp(h * 4.0, 0.0, 1.0)) * 0.35;
      base = remap(base, erosion, 1.0, 0.0, 1.0);
    }
    #endif
    return clamp(base, 0.0, 1.0);
  }

  void main() {
    vec3 dir = panoToDir(vUv);
    float dy = dir.y;
    if (uCoverage <= 0.001 || dy < 0.0005) { gl_FragColor = vec4(0.0); return; }
    float t0 = hastaAltura(uBase, dy), t1 = hastaAltura(uTop, dy);
    float span = min(t1 - t0, 9000.0);
    if (t0 > uFogDist * 3.5) { gl_FragColor = vec4(0.0); return; }
    float dt = span / float(STEPS);
    float t = t0 + dt * hash13(vec3(gl_FragCoord.xy, 1.7));

    float cosT = dot(dir, uSunDir);
    // dos lóbulos: el de adelante da los bordes plateados a contraluz, el de atrás algo de luz al revés
    float fase = mix(hgPhase(cosT, 0.72), hgPhase(cosT, -0.2), 0.45) * 4.0 * PI;
    vec3 sunDir = normalize(vec3(uSunDir.x, max(uSunDir.y, 0.04), uSunDir.z));
    float sigmaK = 0.03 * uDensity;
    float largo = (uTop - uBase) * 0.22;

    vec3 col = vec3(0.0);
    float T = 1.0;
    float tPeso = 0.0, pesoT = 0.0;
    for (int i = 0; i < STEPS; i++) {
      vec3 p = dir * t;
      float alt = t * dy + t * t / (2.0 * R);
      float h = (alt - uBase) / (uTop - uBase);
      float d = densidad(p, h, true);
      if (d > 0.002) {
        float sigma = d * sigmaK;
        // sombra propia: unos pasos hacia el sol, cada uno más largo
        float od = 0.0, s = 0.0, paso = largo / float(LIGHT_STEPS);
        for (int j = 0; j < LIGHT_STEPS; j++) {
          s += paso * (float(j) + 0.5);
          vec3 pl = p + sunDir * s;
          float hl = (alt + sunDir.y * s - uBase) / (uTop - uBase);
          od += densidad(pl, hl, false) * sigmaK * paso * (float(j) + 0.5);
        }
        // Beer-Lambert más octavas de dispersión múltiple (Wrenninge/Frostbite) y "polvo" (bordes oscuros de frente)
        float beer = exp(-od) + 0.5 * exp(-od * 0.35) + 0.25 * exp(-od * 0.1);
        float polvo = mix(1.0, 1.0 - exp(-d * 6.0), 0.5 * (1.0 - cosT) * 0.5 + 0.25);
        vec3 sol = uSunColor * beer * polvo * fase;
        vec3 amb = mix(uAmbBottom, uAmbTop, clamp(h, 0.0, 1.0));
        vec3 S = sol + amb;
        float Tr = exp(-sigma * dt);
        col += T * S * (1.0 - Tr);
        tPeso += t * T * (1.0 - Tr); pesoT += T * (1.0 - Tr);
        T *= Tr;
        if (T < 0.02) break;
      }
      t += dt;
    }
    float alfa = 1.0 - T;
    // la bruma del horizonte: lejos, las nubes toman el color del horizonte y se desvanecen
    float dist = pesoT > 0.0 ? tPeso / pesoT : t0;
    float bruma = 1.0 - exp(-dist / uFogDist);
    col = mix(col, uHorizon * alfa, bruma * 0.85);
    float fade = exp(-pow(dist / (uFogDist * 2.5), 2.0)) * smoothstep(0.0, 0.03, dy);
    gl_FragColor = vec4(col * fade, alfa * fade);
  }
`;

// ---------- domo ----------
const DOMO_VS = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uRayleigh;
  uniform float uTurbidity;
  uniform float uMieCoefficient;
  varying vec3 vDir;
  varying vec3 vBetaR;
  varying vec3 vBetaM;
  varying float vSunE;
  // Preetham, de three/examples/jsm/objects/Sky.js
  const float e = 2.718281828459045;
  const vec3 totalRayleigh = vec3(5.804542996261093E-6, 1.3562911419845635E-5, 3.0265902468824876E-5);
  const vec3 MieConst = vec3(1.8399918514433978E14, 2.7798023919660528E14, 4.0790479543861094E14);
  const float cutoffAngle = 1.6110731556870734;
  const float steepness = 1.5;
  const float EE = 1000.0;
  float sunIntensity(float zenithAngleCos) {
    zenithAngleCos = clamp(zenithAngleCos, -1.0, 1.0);
    return EE * max(0.0, 1.0 - pow(e, -((cutoffAngle - acos(zenithAngleCos)) / steepness)));
  }
  vec3 totalMie(float T) { float c = (0.2 * T) * 10E-18; return 0.434 * c * MieConst; }
  void main() {
    vDir = (modelMatrix * vec4(position, 0.0)).xyz;
    // centrado en la cámara (sin la traslación de la vista) y al fondo (z = w)
    gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(vDir, 1.0);
    gl_Position.z = gl_Position.w;
    vSunE = sunIntensity(uSunDir.y);
    vBetaR = totalRayleigh * uRayleigh;
    vBetaM = totalMie(uTurbidity) * uMieCoefficient;
  }
`;
const DOMO_FS = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uMieDirectionalG;
  uniform sampler2D uClouds;
  uniform vec3 uGradTop;
  uniform vec3 uGradBottom;
  uniform vec3 uHorizon;
  uniform float uGradMix;
  uniform float uHorizonBlend;
  uniform float uStars;
  uniform float uTime;
  uniform float uSkyGain;
  uniform float uHaze;
  uniform float uSaturation;
  varying vec3 vDir;
  varying vec3 vBetaR;
  varying vec3 vBetaM;
  varying float vSunE;
  ${COMUN}
  const float rayleighZenithLength = 8.4E3;
  const float mieZenithLength = 1.25E3;
  const float sunAngularDiameterCos = 0.9999566769464484;
  const float THREE_OVER_SIXTEENPI = 0.05968310365946075;
  float rayleighPhase(float cosTheta) { return THREE_OVER_SIXTEENPI * (1.0 + cosTheta * cosTheta); }

  vec3 estrellas(vec3 d) {
    vec3 p = d * 260.0; vec3 c = floor(p); vec3 f = fract(p);
    float h = hash13(c);
    if (h < 0.93) return vec3(0.0);
    vec3 sp = 0.2 + 0.6 * vec3(hash13(c + 1.3), hash13(c + 2.7), hash13(c + 5.1));
    float r = length(f - sp);
    float brillo = pow((h - 0.93) / 0.07, 3.0) * 1.6 + 0.08;
    float titila = 0.75 + 0.25 * sin(uTime * (1.5 + 4.0 * h) + h * 91.0);
    vec3 tono = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.88, 0.7), hash13(c + 9.1));
    return tono * brillo * titila * smoothstep(0.32, 0.0, r);
  }

  void main() {
    vec3 direction = normalize(vDir);
    vec3 up = vec3(0.0, 1.0, 0.0);
    // ---- Preetham (Sky.js) ----
    float zenithAngle = acos(max(0.0, dot(up, direction)));
    float inverse = 1.0 / (cos(zenithAngle) + 0.15 * pow(93.885 - ((zenithAngle * 180.0) / PI), -1.253));
    float sR = rayleighZenithLength * inverse;
    float sM = mieZenithLength * inverse;
    vec3 Fex = exp(-(vBetaR * sR + vBetaM * sM));
    float cosTheta = dot(direction, uSunDir);
    float rPhase = rayleighPhase(cosTheta * 0.5 + 0.5);
    vec3 betaRTheta = vBetaR * rPhase;
    float mPhase = hgPhase(cosTheta, uMieDirectionalG);
    vec3 betaMTheta = vBetaM * mPhase;
    vec3 Lin = pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * (1.0 - Fex), vec3(1.5));
    Lin *= mix(vec3(1.0), pow(vSunE * ((betaRTheta + betaMTheta) / (vBetaR + vBetaM)) * Fex, vec3(0.5)), clamp(pow(1.0 - dot(up, uSunDir), 5.0), 0.0, 1.0));
    vec3 L0 = vec3(0.1) * Fex;
    float sundisk = smoothstep(sunAngularDiameterCos, sunAngularDiameterCos + 0.00002, cosTheta);
    vec3 sol = (vSunE * 19000.0 * Fex) * sundisk * 0.02;
    vec3 texColor = (Lin + L0) * 0.04 + vec3(0.0, 0.0003, 0.00075);
    vec3 cielo = pow(texColor, vec3(1.0 / 2.4)) * 0.5 * uSkyGain; // 0.5: la exposición con la que se ve bien Sky.js
    // el gamma de Preetham lava el color; se le devuelve saturación (el tone mapping la vuelve a comer)
    float lum = dot(cielo, vec3(0.2126, 0.7152, 0.0722));
    cielo = max(mix(vec3(lum), cielo, uSaturation), 0.0);

    // ---- degradé del clima (noche, cubierto) ----
    float y = max(direction.y, 0.0);
    vec3 grad = mix(uGradBottom, uGradTop, pow(y, 0.55));
    cielo = mix(cielo, grad, uGradMix);
    sol *= 1.0 - uGradMix;

    // ---- estrellas ----
    vec3 est = uStars > 0.0 ? estrellas(direction) * uStars * smoothstep(0.0, 0.2, direction.y) : vec3(0.0);

    // ---- nubes ----
    vec4 nubes = direction.y > 0.0 ? texture2D(uClouds, dirToPano(direction)) : vec4(0.0);
    vec3 color = (cielo + sol + est) * (1.0 - nubes.a) + nubes.rgb;

    // ---- horizonte: al color de la niebla (el de la escena), y debajo del horizonte, igual ----
    float banda = 1.0 - smoothstep(0.0, 0.1 + 0.2 * uHaze, direction.y);
    color = mix(color, uHorizon, banda * uHorizonBlend);
    if (direction.y < 0.0) color = mix(color, uHorizon, smoothstep(0.0, -0.05, direction.y));
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Crea el cielo.
 * @param {{
 *   THREE: typeof import('three'),
 *   climate?: ReturnType<typeof import('../src/index.js').createClimate>,
 *   radius?: number, seed?: number,
 * } & Partial<SkySettings>} o
 * - THREE: el módulo three de la app. climate: si se pasa, se engancha (como attach(climate)).
 * - radius: radio del domo en unidades de la escena; cosmético (el domo va siempre al fondo).
 * - seed: semilla del ruido de las nubes.
 */
export function createSky({ THREE, climate, radius = 400000, seed = 7, ...opciones } = /** @type {any} */ ({})) {
  if (!THREE?.ShaderMaterial) throw new TypeError('createSky necesita { THREE }: el módulo three de la app');
  /** @type {SkySettings} */
  const A = { ...DEFAULTS };
  validar(opciones);
  Object.assign(A, opciones);
  capaValida(A);
  let Q = skyQuality(A.quality);

  // ruido 3D (una vez)
  const ruido = cloudNoise({ seed });
  const textura3D = (/** @type {Uint8Array} */ datos, /** @type {number} */ n) => {
    const t = new THREE.Data3DTexture(datos, n, n, n);
    t.format = THREE.RedFormat; t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    t.unpackAlignment = 1; t.needsUpdate = true;
    return t;
  };
  const forma = textura3D(ruido.shape, ruido.size);
  const detalle = textura3D(ruido.detail, ruido.detailSize);

  const panorama = () => new THREE.WebGLRenderTarget(Q.panorama[0], Q.panorama[1], {
    type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
  });
  let rt = panorama();

  const V3 = () => new THREE.Vector3();
  const U = {
    uShape: { value: forma }, uDetail: { value: detalle }, uClouds: { value: rt.texture },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: V3() },
    uAmbTop: { value: V3() }, uAmbBottom: { value: V3() }, uHorizon: { value: V3() },
    uGradTop: { value: V3() }, uGradBottom: { value: V3() }, uGradMix: { value: 0 },
    uCoverage: { value: 0 }, uDensity: { value: 1 }, uBase: { value: 1400 }, uTop: { value: 3600 },
    uTime: { value: 0 }, uWind: { value: new THREE.Vector2() }, uScale: { value: 1 }, uFogDist: { value: 26000 },
    uRayleigh: { value: 1 }, uTurbidity: { value: 2 }, uMieCoefficient: { value: 0.005 }, uMieDirectionalG: { value: 0.8 },
    uStars: { value: 0 }, uSkyGain: { value: 1 }, uSaturation: { value: 1.6 }, uHorizonBlend: { value: 0.65 }, uHaze: { value: 0 },
  };

  const defines = () => ({ STEPS: Q.steps, LIGHT_STEPS: Q.lightSteps, DETAIL: Q.detail ? 1 : 0 });
  const matNubes = new THREE.ShaderMaterial({ uniforms: U, vertexShader: NUBES_VS, fragmentShader: NUBES_FS, defines: defines(), depthTest: false, depthWrite: false, toneMapped: false });
  const escenaNubes = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), matNubes);
  quad.frustumCulled = false;
  escenaNubes.add(quad);
  const camNubes = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const matDomo = new THREE.ShaderMaterial({ uniforms: U, vertexShader: DOMO_VS, fragmentShader: DOMO_FS, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false });
  const geo = new THREE.SphereGeometry(radius, 48, 24);
  const domo = new THREE.Mesh(geo, matDomo);
  domo.name = 'cielo';
  marcar(domo);

  const group = new THREE.Group();
  group.name = 'cielo';
  marcar(group);
  group.add(domo);

  let sucio = true, dibujando = false, tiempo = 0, desdeNubes = Infinity;
  /** @type {import('../src/index.js').ClimateState | null} */ let estado = null;
  const viento = [0, 0];

  /** Recalcula el panorama de las nubes si hace falta (desde el onBeforeRender del domo). @param {import('three').WebGLRenderer} renderer */
  function nubes(renderer) {
    if (!sucio || dibujando) return;
    dibujando = true;
    const antes = renderer.getRenderTarget(), cara = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled, sombras = renderer.shadowMap.autoUpdate;
    renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(rt);
    renderer.render(escenaNubes, camNubes);
    renderer.xr.enabled = xr; renderer.shadowMap.autoUpdate = sombras;
    renderer.setRenderTarget(antes, cara, mip);
    sucio = false; dibujando = false; desdeNubes = 0;
  }
  domo.onBeforeRender = (renderer) => nubes(renderer);

  const color = new THREE.Color();
  const lineal = (/** @type {import('three').Vector3} */ v, /** @type {string} */ hex, k = 1) => { color.set(hex); v.set(color.r * k, color.g * k, color.b * k); };

  /** Pasa el estado del clima a los uniformes. @param {import('../src/index.js').ClimateState} s */
  function aplicarEstado(s) {
    estado = s;
    const sc = skyScattering({ haze: s.haze, clouds: s.clouds });
    U.uTurbidity.value = sc.turbidity; U.uRayleigh.value = sc.rayleigh;
    U.uMieCoefficient.value = sc.mieCoefficient; U.uMieDirectionalG.value = sc.mieDirectionalG;
    U.uSunDir.value.fromArray(s.sun.trueDirection).normalize();
    // el sol sobre las nubes: el color del clima (anaranjado al atardecer); sin el recorte de nubosidad
    // (eso ya lo hacen las propias nubes), pero sí apagándose al ponerse
    const elev = s.sun.elevation;
    const sobre = Math.min(1, Math.max(0, (elev + 1) / 3));
    lineal(U.uSunColor.value, s.sun.color, 3.2 * A.sunGain * sobre * (0.55 + 0.45 * Math.min(1, Math.max(0, elev / 25))));
    // la luz del cielo que reciben las nubes: el cielo entero (más claro que el cenit), y la del
    // suelo abajo; con poca luz de día, de la paleta nocturna
    color.set(s.sky.top).lerp(new THREE.Color(s.sky.bottom), 0.55).lerp(new THREE.Color('#ffffff'), 0.25 * s.daylight).multiplyScalar(1.15);
    U.uAmbTop.value.set(color.r, color.g, color.b);
    color.set(s.ambient.ground).lerp(new THREE.Color(s.sky.bottom), 0.4).multiplyScalar(0.75);
    U.uAmbBottom.value.set(color.r, color.g, color.b);
    lineal(U.uHorizon.value, s.sky.bottom);
    lineal(U.uGradTop.value, s.sky.top);
    lineal(U.uGradBottom.value, s.sky.bottom);
    U.uGradMix.value = gradientMix({ elevation: elev, clouds: s.clouds });
    U.uCoverage.value = cloudCoverage(s.clouds, A.coverageOffset);
    U.uStars.value = A.stars ? starVisibility({ elevation: elev, clouds: s.clouds, haze: s.haze }) : 0;
    U.uHaze.value = s.haze;
    U.uFogDist.value = A.fogDistance * (1 - 0.8 * s.haze);
    sucio = true;
  }
  function aplicarAjustes() {
    U.uDensity.value = A.density; U.uBase.value = A.cloudBase; U.uTop.value = A.cloudTop;
    U.uScale.value = A.cloudScale; U.uSkyGain.value = A.skyGain; U.uSaturation.value = A.saturation; U.uHorizonBlend.value = A.horizonBlend;
    if (estado) aplicarEstado(estado);
    sucio = true;
  }
  aplicarAjustes();

  // entorno (opt-in)
  /** @type {{ renderer: import('three').WebGLRenderer, every: number, desde: number, pmrem: import('three').PMREMGenerator, cubo: import('three').WebGLCubeRenderTarget, cam: import('three').CubeCamera, escena: import('three').Scene, salida: import('three').WebGLRenderTarget | null, sol: import('three').Vector3, cov: number } | null} */
  let env = null;
  function rehacerEntorno() {
    if (!env) return;
    const { renderer } = env;
    nubes(renderer); // por si no se dibujó todavía
    env.cam.update(renderer, env.escena);
    env.salida = env.salida ? env.pmrem.fromCubemap(env.cubo.texture, env.salida) : env.pmrem.fromCubemap(env.cubo.texture);
    env.desde = 0;
    env.sol.copy(U.uSunDir.value); env.cov = U.uCoverage.value;
  }

  /** @type {(() => void) | null} */ let soltar = null;

  const cielo = {
    /** El grupo para agregar a la escena. */
    group,
    /** El domo (la malla). */
    mesh: domo,
    /**
     * Pasa un estado del clima (`clima.state()`) y avanza el tiempo `dt` segundos (viento, titilar).
     * @param {import('../src/index.js').ClimateState} state @param {number} [dt]
     */
    update(state, dt = 0) { aplicarEstado(state); if (dt) cielo.tick(dt); return cielo; },
    /** Avanza el tiempo dt segundos: mueve las nubes con el viento y, si hay entorno, lo rehace cada `every`. @param {number} dt */
    tick(dt) {
      if (!(dt > 0)) return cielo;
      tiempo += dt; desdeNubes += dt;
      const w = windOffset(A.wind, A.windSpeed, dt);
      viento[0] += w[0]; viento[1] += w[1];
      // se guarda módulo un período grande del ruido, para no perder precisión en float
      const P = 9000 * 5 * A.cloudScale * 8;
      U.uWind.value.set(((viento[0] % P) + P) % P, ((viento[1] % P) + P) % P);
      U.uTime.value = tiempo % 10000;
      if (A.windSpeed > 0 && (A.cloudFps <= 0 || desdeNubes >= 1 / A.cloudFps)) sucio = true;
      if (env) {
        env.desde += dt;
        // cada `every` si algo se movió; antes (cada 1/4 s como mucho) si el sol o las nubes cambiaron mucho
        const angulo = env.sol.angleTo(U.uSunDir.value) * 180 / Math.PI, dc = Math.abs(env.cov - U.uCoverage.value);
        const algo = angulo > 0.05 || dc > 0.005 || A.windSpeed > 0, mucho = angulo > 3 || dc > 0.08;
        if ((env.desde >= env.every && algo) || (mucho && env.desde >= 0.25)) rehacerEntorno();
      }
      return cielo;
    },
    /** Sigue a un clima: aplica ahora y en cada cambio. Devuelve cómo soltarlo. @param {ReturnType<typeof import('../src/index.js').createClimate>} c */
    attach(c) {
      soltar?.();
      aplicarEstado(c.state());
      const off = c.onChange((s) => aplicarEstado(s));
      soltar = () => { off(); soltar = null; };
      return soltar;
    },
    /** Suelta el clima enganchado. */
    detach() { soltar?.(); return cielo; },
    /**
     * Cambia ajustes (ver SkySettings): { wind, windSpeed, cloudBase, cloudTop, density,
     * coverageOffset, stars, quality, cloudFps, cloudScale, sunGain, skyGain, saturation, horizonBlend, fogDistance }.
     * Sin argumentos, devuelve los actuales.
     * @param {Partial<SkySettings>} [o]
     */
    set(o) {
      if (o === undefined) return structuredClone(A);
      validar(o);
      capaValida({ ...A, ...o });
      const calidad = o.quality !== undefined && o.quality !== A.quality;
      Object.assign(A, o);
      if (calidad) {
        Q = skyQuality(A.quality);
        matNubes.defines = defines(); matNubes.needsUpdate = true;
        rt.dispose(); rt = panorama(); U.uClouds.value = rt.texture;
      }
      aplicarAjustes();
      return cielo;
    },
    /**
     * Opt-in: el cielo como entorno (reflejos, agua, luz de entorno de los PBR). Lo dibuja a un
     * cubemap, lo pasa por PMREM y lo rehace cada `every` segundos (en tick) si el sol o las nubes
     * cambiaron, o enseguida (cada 1/4 s como mucho) si el sol se movió más de 3° o las nubes mucho. Devuelve la textura para `scene.environment` (es siempre la misma: se puede
     * asignar una vez).
     * @param {import('three').WebGLRenderer} renderer @param {{ every?: number, size?: number }} [o]
     */
    environment(renderer, { every = 5, size = 128 } = {}) {
      if (!env) {
        const escena = new THREE.Scene();
        const espejo = new THREE.Mesh(geo, matDomo);
        espejo.frustumCulled = false;
        espejo.onBeforeRender = (r) => nubes(r);
        escena.add(espejo);
        const cubo = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType });
        const cam = new THREE.CubeCamera(1, 10, cubo);
        env = { renderer, every, desde: 0, pmrem: new THREE.PMREMGenerator(renderer), cubo, cam, escena, salida: null, sol: new THREE.Vector3(), cov: -1 };
      }
      env.every = every; env.renderer = renderer;
      rehacerEntorno();
      return /** @type {NonNullable<typeof env.salida>} */ (env.salida).texture;
    },
    /** Libera todo (texturas, render targets, materiales) y lo saca de la escena. */
    dispose() {
      soltar?.();
      group.removeFromParent();
      geo.dispose(); quad.geometry.dispose(); matDomo.dispose(); matNubes.dispose();
      forma.dispose(); detalle.dispose(); rt.dispose();
      if (env) { env.pmrem.dispose(); env.cubo.dispose(); env.salida?.dispose(); env = null; }
    },
  };
  if (climate) cielo.attach(climate);
  return cielo;
}

/** Las banderas para threejs-render-engine y para que nada lo choque. @param {import('three').Object3D} o */
function marcar(o) {
  Object.assign(o.userData, { noEdge: true, noAO: true, noRender: true, isSky: true });
  o.frustumCulled = false;
  o.renderOrder = -1e6;
  o.raycast = () => {};
}

const CLAVES = /** @type {(keyof SkySettings)[]} */ (Object.keys(DEFAULTS));
/** @param {Record<string, any>} o */
function validar(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new TypeError(`los ajustes del cielo van como un objeto: { ${CLAVES.join(', ')} }`);
  for (const [k, v] of Object.entries(o)) {
    if (!CLAVES.includes(/** @type {any} */ (k))) throw new Error(`ajuste desconocido: ${k} (van ${CLAVES.join(', ')})`);
    if (k === 'quality') skyQuality(v);
    else if (k === 'stars') { if (typeof v !== 'boolean') throw new TypeError('stars va true o false'); }
    else if (k === 'wind') { if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) throw new TypeError('wind va [dx, dz]'); }
    else if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${k} va un número`);
  }
}
/** @param {SkySettings} a */
function capaValida(a) {
  if (!(a.cloudTop > a.cloudBase)) throw new RangeError('cloudTop va por encima de cloudBase');
  if (!(a.cloudBase >= 0)) throw new RangeError('cloudBase va desde 0 (metros sobre el piso)');
}
