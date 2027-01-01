// Live sea swell compatibility module.
//
// The single sea model (SEA_HEAVE_TERMS + seaHeight) is defined in
// src/wave.ts and mirrored to GLSL by src/render/wave-glsl.ts. The old
// standalone swell layer that used to live here was not used by the live
// scene and has been removed so rendering, gameplay and board buoyancy all
// sample the same swell.
//
// Wind and current come from a time-indexed forecast (see forecast.ts):
//   - current (plus wind-driven surface drift) advects the whole wave field
//     horizontally through the time integral of surface velocity;
//   - wind raises a short, direction-aligned chop on top of the swell.
// A calm or absent forecast reproduces the original sea exactly.

import { SEA_HEAVE_TERMS, seaHeight } from "./wave.ts";
import { seaHeightGlsl } from "./render/wave-glsl.ts";
import {
  sampleSurfaceWithTerms,
  type ForecastInput,
  type SurfaceSample,
} from "./forecast.ts";

export { SEA_HEAVE_TERMS, seaHeight };
export {
  WIND_CHOP,
  WIND_DRIFT_RATIO,
  createForecast,
  currentAt,
  normalizeForecast,
  sampleForecast,
  surfaceAdvectionAt,
  surfaceDriftAt,
  surfaceDriftVelocity,
  windAt,
  windChopAmplitude,
  windChopHeight,
} from "./forecast.ts";
export type {
  Forecast,
  ForecastInput,
  ForecastPointInput,
  ForecastSample,
  SurfaceSample,
  SurfaceVector,
} from "./forecast.ts";

/**
 * @deprecated Legacy name kept only for the retired src/render/scene.ts
 * import. Returns the generated GLSL mirror of the live SEA_HEAVE_TERMS sea.
 */
export const gerstnerGlsl = seaHeightGlsl;

/** Full surface state at a point: height plus the wind/current driving it. */
export function sampleSurface(
  x: number,
  z: number,
  t: number,
  heaveScale = 1,
  forecast: ForecastInput | null | undefined = null,
): SurfaceSample {
  return sampleSurfaceWithTerms(SEA_HEAVE_TERMS, x, z, t, heaveScale, forecast);
}
