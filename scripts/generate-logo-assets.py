#!/usr/bin/env python3
"""Cut the blue liquid letters out of assets/logo-source-wyatt.jpg and
regenerate every logo surface from that one cutout:

  assets/logo-cutout.png   full-res transparent cutout (source of truth)
  public/logo.webp         corner badge + board deck logo (900px wide)
  public/favicon.svg       64px tile, cutout embedded
  public/favicon-32.png / favicon-16.png
  public/apple-touch-icon.png  180px, solid Night ground
  public/og-image.png      1200x630 share image

Wyatt's own finished logo on a white ground (2027-01-02). The matte is
blueness (B - R) thresholded, holes filled except large low-blue
counters (the A hole stays transparent). The alpha edge is a smooth
signed-distance feather biased slightly inward so no pale fringe or
shadow halo survives, and fringe colours are pulled to the nearest
solid interior colour.

Requires: pip install pillow numpy scipy
Run:  python3 scripts/generate-logo-assets.py
"""
import base64
import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
NIGHT = (6, 42, 58)        # #062a3a
TEAL_DEEP = (10, 74, 99)   # #0a4a63
TEAL_SEA = (14, 122, 138)  # #0e7a8a


def cutout() -> Image.Image:
    arr = np.asarray(
        Image.open(ROOT / "assets/logo-source-wyatt.jpg").convert("RGB")
    ).astype(np.float32)
    blue = arr[..., 2] - arr[..., 0]

    core = ndimage.binary_closing(blue > 22, structure=np.ones((5, 5)))
    filled = ndimage.binary_fill_holes(core)
    holes = filled & ~core
    lab, n = ndimage.label(holes)
    for i in range(1, n + 1):
        m = lab == i
        if m.sum() > 100 and blue[m].mean() < 6:
            filled[m] = False
    lab, n = ndimage.label(filled)
    sizes = ndimage.sum(filled, lab, range(1, n + 1))
    keep = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s > 400])
    keep = ndimage.binary_opening(keep, structure=np.ones((3, 3)))
    keep = ndimage.binary_closing(keep, structure=np.ones((3, 3)))
    lab, n = ndimage.label(keep)
    sizes = ndimage.sum(keep, lab, range(1, n + 1))
    keep = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s > 400])

    din = ndimage.distance_transform_edt(keep)
    dout = ndimage.distance_transform_edt(~keep)
    signed = din - dout
    alpha = np.clip((signed - 1.1) / 2.0, 0, 1)
    alpha = alpha * alpha * (3 - 2 * alpha)
    alpha = ndimage.gaussian_filter(alpha, 0.6)

    solid = din > 5
    _, inds = ndimage.distance_transform_edt(~solid, return_indices=True)
    nearest = arr[inds[0], inds[1]]
    band = np.clip(1 - (din - 1.1) / 5, 0, 1)[..., None]
    fg = arr * (1 - band * 0.9) + nearest * (band * 0.9)
    fg = np.where(solid[..., None], arr, fg)

    img = Image.fromarray(np.dstack([fg, alpha * 255]).astype(np.uint8), "RGBA")
    bbox = img.getchannel("A").getbbox()
    pad = 12
    return img.crop((
        max(0, bbox[0] - pad), max(0, bbox[1] - pad),
        min(img.width, bbox[2] + pad), min(img.height, bbox[3] + pad),
    ))


def scaled(img: Image.Image, width: int) -> Image.Image:
    return img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)


def tile(logo: Image.Image, size: int, logo_width: int, radius: int = 0) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=NIGHT + (255,))
    mark = scaled(logo, logo_width)
    canvas.paste(mark, ((size - mark.width) // 2, (size - mark.height) // 2), mark)
    return canvas


def main() -> None:
    logo = cutout()
    logo.save(ROOT / "assets/logo-cutout.png")

    public = ROOT / "public"
    scaled(logo, 900).save(public / "logo.webp", quality=88, method=6)

    # favicon.svg: Night tile with the cutout embedded as a 160px PNG.
    buf = io.BytesIO()
    scaled(logo, 160).save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode()
    mark_h = round(54 * logo.height / logo.width)
    (public / "favicon.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        '<rect width="64" height="64" rx="14" fill="#062a3a"/>'
        f'<image x="5" y="{(64 - mark_h) / 2:.1f}" width="54" height="{mark_h}" '
        f'href="data:image/png;base64,{b64}"/></svg>'
    )
    tile(logo, 32, 28, radius=7).save(public / "favicon-32.png")
    tile(logo, 16, 14, radius=3).save(public / "favicon-16.png")
    tile(logo, 180, 162).convert("RGB").save(public / "apple-touch-icon.png")

    # og:image: deep-teal vertical gradient + big centred cutout.
    og = Image.new("RGB", (1200, 630))
    px = og.load()
    stops = [(0.0, NIGHT), (0.55, TEAL_DEEP), (1.0, TEAL_SEA)]
    for y in range(630):
        t = y / 629
        for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
            if t0 <= t <= t1:
                f = (t - t0) / (t1 - t0)
                row = tuple(round(c0[i] + (c1[i] - c0[i]) * f) for i in range(3))
                break
        for x in range(1200):
            px[x, y] = row
    mark = scaled(logo, 980)
    og.paste(mark, ((1200 - mark.width) // 2, (630 - mark.height) // 2), mark)
    og.save(public / "og-image.png", optimize=True)

    print("cutout", logo.size, "->", ", ".join(sorted(p.name for p in public.iterdir())))


if __name__ == "__main__":
    main()
