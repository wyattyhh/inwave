#!/usr/bin/env python3
"""Cut the blue liquid letters out of assets/logo-source-wyatt.png and
regenerate every logo surface from that one cutout:

  assets/logo-cutout.png   full-res transparent cutout (source of truth)
  public/logo.webp         corner badge + board deck logo (900px wide)
  public/favicon.svg       64px tile, cutout embedded
  public/favicon-32.png / favicon-16.png
  public/apple-touch-icon.png  180px, solid Night ground
  public/og-image.png      1200x630 share image

Wyatt's own finished logo, supplied as a transparent PNG (2027-01-02,
sent zipped so the alpha survived). His alpha is used exactly as-is;
the cutout step only trims to the alpha bounding box.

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
    img = Image.open(ROOT / "assets/logo-source-wyatt.png").convert("RGBA")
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
