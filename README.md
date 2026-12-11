# threejs-climate-engine

El clima de una escena como datos. Un **lugar** (latitud, longitud, zona horaria, hacia dónde
queda el norte en la escena), un **momento** (fecha y hora de reloj del lugar) y el **tiempo**
(nubosidad, neblina) → dónde está el sol y cómo ilumina: dirección, color e intensidad del sol,
colores del cielo, luz ambiente, entorno, neblina y exposición.

El núcleo es puro (sin three ni DOM, JS + JSDoc, sin build ni dependencias): devuelve valores
planos. Un adaptador los aplica; el de [threejs-render-engine](../threejs-render-engine) viene
incluido, y con three pelado son cuatro líneas (ver `examples/`).

```js
import { createClimate } from 'threejs-climate-engine';
import { attach } from 'threejs-climate-engine/render-engine';

const clima = createClimate({ lat: -34.6037, lon: -58.3816, timezone: 'America/Argentina/Buenos_Aires', north: 0 });
clima.set({ date: '2026-06-21', time: '17:30', weather: 'partly' });
clima.state();   // { sun: { azimuth, elevation, direction, color, intensity }, sky: { top, bottom }, ambient, … }
clima.times();   // { sunrise: '08:00', solarNoon: '12:55', sunset: '17:50', … }
clima.path(15);  // el recorrido del sol en el día

const enganche = attach(motor, clima);   // el sol y el cielo del motor siguen al clima
clima.advance(30);                       // media hora después
enganche.detach();                       // el motor vuelve a su preset
```

## Convenciones

- Ángulos en grados. Latitud positiva al norte, longitud positiva al este.
- **Azimut** desde el norte, en sentido horario (90 este, 180 sur, 270 oeste). **Elevación**
  sobre el horizonte, con refracción (la que se ve).
- **Escena con Y arriba.** `north` es hacia dónde queda el norte en la escena: grados desde
  `-Z` girando hacia `+X` (visto desde arriba, horario). Con `north: 0`: norte `-Z`, este `+X`,
  sur `+Z`, oeste `-X`. Un plano con la flecha del norte a 30° de "arriba" es `north: 30`.
- `sun.direction` apunta **hacia** el sol y nunca baja de 1° (una luz desde debajo del piso
  ilumina desde abajo); de noche la intensidad es 0. La dirección real está en `sun.trueDirection`.
- Zona horaria: un nombre IANA (`'Europe/Madrid'`, respeta los cambios de horario) o horas fijas
  (`-3`). Por defecto, la del sistema.

## Qué hay

| | |
|---|---|
| `src/sun.js` | posición del sol (NOAA), refracción, salida/mediodía/puesta, día y noche polar, recorrido, dirección en la escena |
| `src/light.js` | color e intensidad del sol por masa de aire, paleta del cielo por elevación, nubosidad, ambiente, neblina, exposición |
| `src/time.js` | hora de reloj de un lugar ↔ instante, con Intl |
| `src/index.js` | `createClimate()`, `WEATHER` (`clear`, `partly`, `cloudy`, `overcast`, `fog`), `defineWeather()` |
| `adapters/render-engine.js` | `toPreset(state)` → preset parcial para `motor.tweak()`; `attach(motor, clima, { maxFps })` |
| `src/atmosphere.js` | lo puro del cielo: dispersión de Preetham por neblina/nubosidad, cobertura, perfil de nubes por altura, distancia a la capa (Tierra curva), estrellas, calidades, viento |
| `src/noise.js` | ruido 3D que se repite (Perlin, Worley, Perlin-Worley) para las nubes |
| `adapters/sky.js` | `createSky({ THREE, … })`: domo con cielo físico, noche con estrellas y nubes volumétricas (three) |

La luz no es un modelo físico de cielo: es uno aproximado y barato, pensado para que se vea
creíble y cambie suave. La paleta del cielo son datos (`palette`).

**Precisión.** El sol: ~0,01° en la posición y ~1 min en salida y puesta entre 1800 y 2100
(comparado con timeanddate.com en las pruebas).

## Cielo (`threejs-climate-engine/sky`)

Un domo con el cielo de Preetham (port del `Sky.js` de three: cambia de color con el sol, disco
solar), noche con el degradé del clima y estrellas que aparecen al bajar el sol, y nubes
volumétricas: raymarching de una capa entre `cloudBase` y `cloudTop` (metros) sobre ruido
Perlin-Worley 3D precomputado, cobertura = `clima.clouds`, viento, Beer-Lambert con dispersión
múltiple aproximada y Henyey-Greenstein de dos lóbulos (bordes plateados a contraluz, base
oscura), luz del color del sol del clima (anaranjada al atardecer) y bruma hacia el horizonte.

```js
import { createSky } from 'threejs-climate-engine/sky';

const cielo = createSky({ THREE, radius: 400000 /* cm, cosmético */, quality: 'media' });
scene.add(cielo.group);
cielo.attach(clima);                   // o cielo.update(clima.state()) cuando quieras
// en el loop:
cielo.tick(dt);                        // viento y titilar de las estrellas
cielo.set({ wind: [1, 0], windSpeed: 15, cloudBase: 1400, cloudTop: 3600, density: 1,
            coverageOffset: 0, stars: true, quality: 'alta' });
scene.environment = cielo.environment(renderer, { every: 5 });   // opt-in: reflejos del cielo
cielo.dispose();
```

- **Dibujo de fondo.** El domo va centrado en la cámara y al fondo (z = w): no escribe
  profundidad, no tapa la geometría, no lo recorta el `far` de la cámara (por eso `radius` es
  cosmético), `frustumCulled = false`, `renderOrder` muy bajo, `material.fog = false`, y no lo
  toca ningún raycaster.
- **Las nubes viven en metros**, sea cual sea la unidad de la escena: a 1,5 km, que la cámara se
  mueva unos metros no cambia nada (no hay paralaje).
- **Costo.** Las nubes se calculan en un panorama de la media esfera de arriba (512×256,
  1024×512 o 1536×768 según `quality`, con 24/40/64 pasos y 3/4/6 hacia el sol) y el domo lo lee
  a resolución completa: el costo no depende del tamaño de la ventana. Se recalcula solo cuando
  algo cambia (con viento, cada cuadro; `cloudFps` lo limita). El ruido 3D (64³ + 32³) se genera
  al crear el cielo: ~300 ms de CPU.
- **Horizonte = niebla.** La franja del horizonte (y lo que hay debajo) se lleva a
  `state.sky.bottom`, el mismo color que usa la niebla del adaptador render-engine: el piso con
  niebla y el cielo se juntan sin costura (`horizonBlend`).
- **Tono.** Colores en lineal y los chunks de tone mapping de three: dibujado directo a la
  pantalla toma el tone mapping del renderer; dentro de un EffectComposer sale en lineal HDR y lo
  tonemapea su OutputPass.

### Con threejs-render-engine

```js
const cielo = createSky({ THREE, radius: 400000 });
motor.scene.add(cielo.group);
attach(motor, clima);                  // adapters/render-engine.js: sol, luz, niebla, exposición
cielo.attach(clima);
// en el loop de la app (o en el del motor): cielo.tick(dt)
```

- No hace falta apagar el cielo del estudio: el domo se dibuja encima de `scene.background`.
  La niebla del motor (`P.fog`, color `P.sky.bottom` o `background`) no toca al domo
  (`fog = false`) y su color es el del horizonte del domo, así que se funden. Con
  `motor.show({ sky: true })` el fondo de respaldo es el degradé del clima.
- El domo lleva `userData.noEdge`, `noAO` y `noRender`: queda fuera del contorno fino, de la
  oclusión ambiental y del **render final** (el path tracer no entiende ShaderMaterial): ahí se
  sigue viendo el degradé `preset.render.sky/ground` que pone `toPreset()`.
- Reflejos: el motor maneja `scene.environment` (lo vuelve a poner en cada preset/HDRI). Si se
  quiere que el agua y los metales reflejen este cielo, asignar `cielo.environment(renderer)`
  después de cada cambio de preset del motor.

## Pruebas

```
node --test
```

Lo que se ve, a ojo en `examples/index.html` (servido por HTTP desde la raíz del repo:
`python3 -m http.server` y abrir `/examples/`).

Ejemplos: `examples/index.html` (sol y luz) y `examples/cielo.html` (cielo con nubes, sliders de
hora, fecha, nubosidad, neblina, viento y calidad).

## Próximo

Luna (posición y fase) para la noche (el cielo no tiene luna todavía), estrellas que giren con la
hora sideral, reloj con eventos (amanecer, anochecer), lluvia/nieve y
viento como datos, clima real de una ciudad.

## Licencia

MIT
