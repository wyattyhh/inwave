#!/usr/bin/env python3
"""Cut the inwave logo out of its source plate and emit the shipped assets.

Source: ``assets/logo-source.webp`` — a 3D chrome "inwave" wordmark rendered
on a warm cream plate (soft gradient + soft drop shadow). The shipped mark is
a transparent cutout: the plate, the shadow and the warm halo are removed and
every edge pixel is un-premultiplied against the *local* plate colour, so the
mark has clean edges and no cream fringe when it is composited on a dark sea.

Why raster and not a traced vector: the mark is continuous-tone chrome. A
faithful vector trace needs one flat path per visible facet (measured with
vtracer: 2.6 MB / 8827 paths for the fine trace, 296 KB / 564 paths posterised
to 16 colours with visible banding), which is both far larger than the
optimised raster and a worse picture. The shipped logo is therefore an
optimised transparent raster plus an SVG wrapper around it.

Outputs (public/):
  logo.webp.b64  512px wide, transparent  — runtime raster (corner badge, deck)
  logo.png.b64   341px wide, transparent  — lossless raster, embedded in logo.svg
  logo.svg       SVG wrapper that embeds the PNG raster (self-contained)

The two rasters are written as base64 sidecars: the repository is pushed
through a text-only GitHub transport that cannot carry raw PNG/WebP bytes as
a file body, so the sidecar is the canonical form in git and scripts/build.mjs
decodes it back into the exact binary bytes for dist/.

Requires: pip install numpy opencv-python pillow
Run:      python3 scripts/generate-logo.py
"""
import base64
import io
import io
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "logo-source.webp"
OUT = ROOT / "public"

PNG_WIDTH = 341   # lossless raster + the raster embedded in logo.svg
WEBP_WIDTH = 512  # runtime raster

# Alpha ramp on the "blueness" residual (B - R) against the estimated plate.
# The cream plate sits at ~-0.06; the chrome mark is strongly positive. No
# plate pixel in this source exceeds 0.037, so 0.040 is a safe zero crossing.
ALPHA_LO = 0.040
ALPHA_HI = 0.105
PLATE_BLUR = 151  # normalised-convolution radius for the plate estimate


def plate_estimate(rgb: np.ndarray, bg_mask: np.ndarray) -> np.ndarray:
    """Smooth background plate under a normalised convolution (handles the
    vignette); the ratio keeps the estimate independent of the mask."""
    num = cv2.blur(rgb * bg_mask[..., None], (PLATE_BLUR, PLATE_BLUR),
                   borderType=cv2.BORDER_REPLICATE)
    den = cv2.blur(bg_mask, (PLATE_BLUR, PLATE_BLUR), borderType=cv2.BORDER_REPLICATE)
    return num / np.maximum(den, 1e-6)[..., None]


def cut_out(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (foreground RGB, alpha) for the mark on a transparent ground."""
    height, width = rgb.shape[:2]
    blu = rgb[..., 2] - rgb[..., 0]

    rough = cv2.dilate((blu > 0.02).astype(np.uint8),
                        np.ones((25, 25), np.uint8), iterations=2)
    bg_mask = (rough == 0).astype(np.float32)

    plate = plate_estimate(rgb, bg_mask)
    residual = blu - (plate[..., 2] - plate[..., 0])

    ramp = np.clip((residual - ALPHA_LO) / (ALPHA_HI - ALPHA_LO), 0.0, 1.0)
    alpha = (ramp * ramp * (3.0 - 2.0 * ramp)).astype(np.float32)

    # Silhouette: close the rim notches where a specular highlight reaches the
    # outline, keep only the blob the blue signal found, then fill the
    # interior holes (the highlights are opaque parts of the mark, not gaps).
    core = (alpha > 0.5).astype(np.uint8)
    closed = cv2.morphologyEx(core, cv2.MORPH_CLOSE,
                              cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
    count, labels = cv2.connectedComponents(closed, connectivity=8)
    keep = sorted(set(np.unique(labels[core > 0]).tolist()) - {0})
    closed = np.isin(labels, keep).astype(np.uint8)
    flood = closed.copy()
    cv2.floodFill(flood, np.zeros((height + 2, width + 2), np.uint8), (0, 0), 2)
    filled = np.where(flood == 0, 1, closed).astype(np.uint8)

    alpha = alpha.copy()
    alpha[filled > 0] = 1.0

    # Un-premultiply against the *local* plate (inpainted, so the soft shadow
    # under the mark is part of the background the edge sits on). This is what
    # removes the cream fringe: without it, edge pixels keep the plate colour.
    region = cv2.dilate((alpha > 0.004).astype(np.uint8),
                        np.ones((9, 9), np.uint8), iterations=1)
    local = cv2.inpaint((rgb * 255).astype(np.uint8), region, 15,
                        cv2.INPAINT_TELEA).astype(np.float32) / 255.0
    safe = np.maximum(alpha, 1e-3)[..., None]
    foreground = np.clip((rgb - (1.0 - safe) * local) / safe, 0.0, 1.0)
    return foreground, alpha


def write_b64(path: Path, data: bytes) -> None:
    """Write a binary asset as a base64 sidecar next to its public/ name.

    The repository is pushed through a text-only GitHub transport, which
    cannot carry raw PNG/WebP bytes as a file body. The sidecar is the
    asset's canonical form in git; scripts/build.mjs (and the dev server)
    decode it back into the exact binary bytes before copying it to dist/.
    """
    sidecar = path.with_name(path.name + ".b64")
    sidecar.write_bytes(base64.b64encode(data))


def asset_size(directory: Path, name: str) -> int:
    """Size of an asset in public/, whether it is text or a base64 sidecar."""
    plain = directory / name
    if plain.exists():
        return plain.stat().st_size
    sidecar = directory / (name + ".b64")
    if sidecar.exists():
        return len(base64.b64decode(sidecar.read_bytes()))
    return 0


def main() -> None:
    source = Image.open(SRC).convert("RGB")
    rgb = np.asarray(source).astype(np.float32) / 255.0
    foreground, alpha = cut_out(rgb)

    rgba = np.dstack([foreground, alpha])
    cut = Image.fromarray((rgba * 255.0 + 0.5).astype(np.uint8), "RGBA")

    # Tight crop to the mark's content.
    ys, xs = np.nonzero(np.asarray(cut)[..., 3] > 2)
    pad = 4
    box = (max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad),
           min(cut.width, int(xs.max()) + 1 + pad), min(cut.height, int(ys.max()) + 1 + pad))
    cut = cut.crop(box)

    OUT.mkdir(exist_ok=True)

    png_height = round(cut.height * PNG_WIDTH / cut.width)
    png = cut.resize((PNG_WIDTH, png_height), Image.LANCZOS)
    png_buffer = io.BytesIO()
    png.save(png_buffer, format="PNG", optimize=True, compress_level=9)
    png_bytes = png_buffer.getvalue()
    write_b64(OUT / "logo.png", png_bytes)

    webp_height = round(cut.height * WEBP_WIDTH / cut.width)
    webp = cut.resize((WEBP_WIDTH, webp_height), Image.LANCZOS)
    webp_buffer = io.BytesIO()
    webp.save(webp_buffer, format="WEBP", quality=90, method=6)
    write_b64(OUT / "logo.webp", webp_buffer.getvalue())

    # SVG wrapper: a self-contained <image> around the lossless raster, so the
    # mark can be used as a plain SVG asset (and tinted via CSS mask where a
    # browser supports it) without shipping a second copy of the artwork.
    encoded = base64.b64encode(png_bytes).decode("ascii")
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        f'xmlns:xlink="http://www.w3.org/1999/xlink" '
        f'viewBox="0 0 {PNG_WIDTH} {png_height}" width="{PNG_WIDTH}" height="{png_height}" '
        'role="img" aria-label="inwave">\n'
        '  <title>inwave</title>\n'
        f'  <image x="0" y="0" width="{PNG_WIDTH}" height="{png_height}" '
        f'href="data:image/png;base64,{encoded}"/>\n'
        '</svg>\n'
    )
    (OUT / "logo.svg").write_text(svg, encoding="utf-8")

    print(f"logo content box: {cut.width}x{cut.height}px (source 2048x1152)")
    for name in ("logo.png", "logo.webp", "logo.svg"):
        print(f"public/{name}: {asset_size(OUT, name) / 1024:.1f} KB")


if __name__ == "__main__":
    main()
