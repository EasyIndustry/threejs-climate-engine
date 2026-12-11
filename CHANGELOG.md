# Cambios

## 0.2.1 — 2026-12-11

- Compatible con three 0.187: los ejemplos pasan a three 0.187.0 y a `PCFShadowMap` (three sacó
  `PCFSoftShadowMap` y avisaba en la consola). El cielo, las nubes y el entorno PMREM andan igual
  (probados con 0.187); el código no cambia.

## 0.2.0 — 2026-12-10

- Cielo de verdad: `adapters/sky.js` (`threejs-climate-engine/sky`) con `createSky({ THREE, … })`:
  domo con el cielo de Preetham (port de `Sky.js` de three) que sigue al sol del clima, disco
  solar, noche con degradé y estrellas, nubes volumétricas por raymarching (Perlin-Worley 3D,
  cobertura = nubosidad, viento, Beer-Lambert + Henyey-Greenstein, color del sol del clima,
  bruma al horizonte), calidades `baja`/`media`/`alta`, entorno PMREM opcional
  (`environment(renderer)`), banderas `noEdge`/`noAO`/`noRender` para threejs-render-engine.
- `src/atmosphere.js` y `src/noise.js`: lo puro del cielo y el ruido de las nubes, con pruebas.
- Ejemplo `examples/cielo.html`.

## 0.1.0 — 2026-12-11

- Primera versión: sol NOAA (posición, refracción, salida/mediodía/puesta, día y noche polar,
  recorrido), luz y cielo por elevación y nubosidad, `createClimate`, climas con nombre,
  adaptador para threejs-render-engine (`toPreset`, `attach` con límite de frecuencia y
  `detach`), ejemplo con three pelado.
