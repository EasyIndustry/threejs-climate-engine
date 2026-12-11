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

La luz no es un modelo físico de cielo: es uno aproximado y barato, pensado para que se vea
creíble y cambie suave. La paleta del cielo son datos (`palette`).

**Precisión.** El sol: ~0,01° en la posición y ~1 min en salida y puesta entre 1800 y 2100
(comparado con timeanddate.com en las pruebas).

## Pruebas

```
node --test
```

Lo que se ve, a ojo en `examples/index.html` (servido por HTTP desde la raíz del repo:
`python3 -m http.server` y abrir `/examples/`).

## Próximo

Luna (posición y fase) para la noche, reloj con eventos (amanecer, anochecer), lluvia/nieve y
viento como datos, clima real de una ciudad.

## Licencia

MIT
