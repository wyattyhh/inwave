// Runtime access to the shipped logo raster.
//
// The mark lives in public/ as a static file (public/logo.webp), not as a
// base64 blob inside the bundle: scripts/build.mjs counts only the JS
// initial graph against the gzip budget, and static assets are copied
// verbatim into dist/, so the logo costs the budget nothing.
//
// index.html preloads the file, so the fetch runs in parallel with the JS
// bundle and the raster is usually in the HTTP cache by the time the bundle
// has parsed. It never rejects: a missing or broken file resolves to null
// and the game starts without it.

const LOGO_URL = "./logo.webp";

let pending: Promise<HTMLImageElement | null> | null = null;

/**
 * Load the logo raster. Resolves with the decoded image, or null if the file
 * is missing. The same promise is returned to every caller, so the file is
 * fetched exactly once.
 */
export function loadLogoImage(): Promise<HTMLImageElement | null> {
  if (pending) return pending;
  pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = LOGO_URL;
  });
  return pending;
}

/**
 * Resolve the logo raster, but never wait longer than `ms`. A timeout
 * resolves to null; the caller can still subscribe to `loadLogoImage()`
 * directly to pick the raster up when it lands late.
 */
export async function loadLogoImageWithin(ms: number): Promise<HTMLImageElement | null> {
  const timeout = new Promise<HTMLImageElement | null>((resolve) => {
    setTimeout(() => resolve(null), ms);
  });
  return Promise.race([loadLogoImage(), timeout]);
}
