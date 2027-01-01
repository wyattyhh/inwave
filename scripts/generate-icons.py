#!/usr/bin/env python3
"""Regenerate the web icon set in public/ from the shipped logo raster.

The mark is the 3D chrome "inwave" wordmark cut out of its source plate by
scripts/generate-logo.py. It is set on the brand's Night tile (docs/brand.md
§2) exactly the way the old slab wordmark was: a rounded deep-teal ground with
the mark centred on it, so the mark reads in a light or a dark browser chrome.

Outputs (public/):
  favicon.svg            64px tile, self-contained (embeds a 64px raster)
  favicon-16.png.b64     16px tile
  favicon-32.png.b64     32px tile
  apple-touch-icon.png.b64  180px tile, solid ground (iOS masks the corners)
  og-image.png.b64       1200x630 page-like deep teal gradient + the mark

The PNGs are written as base64 sidecars: the repository is pushed through a
text-only GitHub transport that cannot carry raw PNG bytes as a file body, so
the sidecar is the canonical form in git and scripts/build.mjs decodes it back
into the exact binary bytes for dist/.

Requires: pip install pillow
Run:      python3 scripts/generate-icons.py   (after scripts/generate-logo.py)
"""
import base64
import io
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public"

NIGHT = (6, 42, 58)        # #062a3a
TEAL_DEEP = (10, 74, 99)   # #0a4a63
TEAL_SEA = (14, 122, 138)  # #0e7a8a

# Mark width as a fraction of the tile. The tab icon keeps the density the
# old slab wordmark had, so the mark sits in the tile the way the browser
# users already know it.
TILE_MARK_RATIO = 0.82
APPLE_MARK_RATIO = 0.78
OG_MARK_WIDTH = 860


def load_mark() -> Image.Image:
    mark = Image.open(io.BytesIO(read_asset(OUT / "logo.png"))).convert("RGBA")
    if mark.width < 100:
        raise SystemExit("public/logo.png missing or too small - run scripts/generate-logo.py")
    return mark


def read_asset(path: Path) -> bytes:
    """Read a public/ asset, transparently handling the base64 sidecar form."""
    if path.exists():
        return path.read_bytes()
    sidecar = path.with_name(path.name + ".b64")
    if sidecar.exists():
        return base64.b64decode(sidecar.read_bytes())
    raise SystemExit(f"{path} missing - run scripts/generate-logo.py")


def write_b64(path: Path, data: bytes) -> None:
    """Write a binary asset as a base64 sidecar next to its public/ name."""
    path.with_name(path.name + ".b64").write_bytes(base64.b64encode(data))


def fit_width(mark: Image.Image, width: int) -> Image.Image:
    height = max(1, round(mark.height * width / mark.width))
    return mark.resize((width, height), Image.LANCZOS)


def tile(size: int, radius: int, mark_ratio: float, mark: Image.Image) -> Image.Image:
    """Night tile with the mark centred."""
    image = Image.new("RGBA", (size, size), NIGHT + (255,))
    if radius > 0:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
        image.putalpha(mask)
    fitted = fit_width(mark, round(size * mark_ratio))
    image.alpha_composite(fitted, ((size - fitted.width) // 2, (size - fitted.height) // 2))
    return image


def og_card(mark: Image.Image) -> Image.Image:
    """Page-like deep teal gradient with the mark centred."""
    width, height = 1200, 630
    image = Image.new("RGBA", (width, height), NIGHT + (255,))
    draw = ImageDraw.Draw(image)
    for y in range(height):
        t = y / (height - 1)
        if t < 0.55:
            k = t / 0.55
            color = tuple(round(NIGHT[i] + (TEAL_DEEP[i] - NIGHT[i]) * k) for i in range(3))
        else:
            k = (t - 0.55) / 0.45
            color = tuple(round(TEAL_DEEP[i] + (TEAL_SEA[i] - TEAL_DEEP[i]) * k) for i in range(3))
        draw.line((0, y, width, y), fill=color + (255,))
    fitted = fit_width(mark, OG_MARK_WIDTH)
    image.alpha_composite(fitted, ((width - fitted.width) // 2, (height - fitted.height) // 2))
    return image


def svg_wrap(raster: Image.Image) -> str:
    buffer = io.BytesIO()
    raster.save(buffer, format="PNG", optimize=True, compress_level=9)
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {raster.width} {raster.height}" width="{raster.width}" height="{raster.height}">\n'
        '  <title>inwave</title>\n'
        f'  <image x="0" y="0" width="{raster.width}" height="{raster.height}" '
        f'href="data:image/png;base64,{encoded}"/>\n'
        '</svg>\n'
    )


def main() -> None:
    mark = load_mark()
    OUT.mkdir(exist_ok=True)

    favicon = tile(64, 14, TILE_MARK_RATIO, mark)
    (OUT / "favicon.svg").write_text(svg_wrap(favicon), encoding="utf-8")

    png16 = io.BytesIO()
    tile(16, 4, TILE_MARK_RATIO, mark).convert("RGB").save(png16, format="PNG", optimize=True)
    write_b64(OUT / "favicon-16.png", png16.getvalue())

    png32 = io.BytesIO()
    tile(32, 7, TILE_MARK_RATIO, mark).convert("RGB").save(png32, format="PNG", optimize=True)
    write_b64(OUT / "favicon-32.png", png32.getvalue())

    # iOS masks the corners itself, so the apple icon keeps a solid ground.
    apple = io.BytesIO()
    tile(180, 0, APPLE_MARK_RATIO, mark).convert("RGB").save(apple, format="PNG", optimize=True)
    write_b64(OUT / "apple-touch-icon.png", apple.getvalue())

    # 256-colour palette + dither: the deep-teal gradient and the mark's
    # chrome still read cleanly, and the OG card drops from 253 KB to ~98 KB.
    og = io.BytesIO()
    og_card(mark).convert("RGB").quantize(
        colors=256, method=Image.MEDIANCUT, dither=Image.FLOYDSTEINBERG
    ).save(og, format="PNG", optimize=True)
    write_b64(OUT / "og-image.png", og.getvalue())

    for name in ("favicon.svg", "favicon-16.png", "favicon-32.png",
                 "apple-touch-icon.png", "og-image.png"):
        print(f"public/{name}: {len(read_asset(OUT / name)) / 1024:.1f} KB")


if __name__ == "__main__":
    main()
