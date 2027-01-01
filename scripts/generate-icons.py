#!/usr/bin/env python3
"""SUPERSEDED 2027-01-01: icons now come from the liquid-logo cutout via
scripts/generate-logo-assets.py. Running this would revert the favicon,
apple-touch-icon and og-image to the old Zilla Slab wordmark. Kept for
reference only.

Regenerate the web icon set in public/ from scripts/wordmark.json.

Wordmark on deep teal (docs/brand.md palette): favicon.svg (+16/32 PNG rasters
for legacy tabs), apple-touch-icon (180, solid ground — iOS masks corners),
og-image (1200x630, page-like deep teal gradient).

Requires: pip install cairosvg
Run:  python3 scripts/generate-icons.py   (after scripts/generate-wordmark.py)
"""
from pathlib import Path

import cairosvg

ROOT = Path(__file__).resolve().parent.parent
WM = __import__("json").loads((ROOT / "scripts/wordmark.json").read_text())
L, C = WM["lettersD"], WM["curlD"]
X0, Y0, X1, Y1 = WM["bounds"]
W = X1 - X0

NIGHT = "#062a3a"; TEAL_DEEP = "#0a4a63"; TEAL_SEA = "#0e7a8a"
BLUE = "#59b8c4"; PINK = "#f2a5b8"
STROKE = WM["curlD"] and 52           # keep in sync with generate-wordmark.py
SLOPE = int(W * 0.176)                # ~100-degree gradient sweep

OUT = ROOT / "public"


def svg_wordmark(s, tx, ty, size, bg, rx=None, bg_grad=False):
    """Wordmark SVG. Word left edge at tx, glyph baseline at ty (SVG y-down).
    The gradient is defined inside the transformed group in font space."""
    if bg_grad:
        bg_def = (f'<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">'
                  f'<stop offset="0" stop-color="{NIGHT}"/>'
                  f'<stop offset="0.55" stop-color="{TEAL_DEEP}"/>'
                  f'<stop offset="1" stop-color="{TEAL_SEA}"/></linearGradient>')
        bg_fill = "url(#bg)"
    else:
        bg_def = ""
        bg_fill = bg
    rrx = f' rx="{rx}"' if rx is not None else ""
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size[0]} {size[1]}">
<defs>{bg_def}<linearGradient id="iw" x1="{X0}" y1="0" x2="{X1}" y2="{SLOPE}" gradientUnits="userSpaceOnUse">
<stop offset="0" stop-color="{BLUE}"/><stop offset="1" stop-color="{PINK}"/></linearGradient></defs>
<rect width="{size[0]}" height="{size[1]}" fill="{bg_fill}"{rrx}/>
<g transform="translate({tx:.3f},{ty:.3f}) scale({s:.6f},{-s:.6f}) translate({-X0},0)">
<path d="{L}" fill="url(#iw)"/>
<path d="{C}" fill="none" stroke="url(#iw)" stroke-width="{STROKE}" stroke-linecap="round" stroke-linejoin="round"/>
</g>
</svg>'''


def baseline_for_center(center_y, s):
    """ty so the vertical span [ty-739s, ty+10s] centres on center_y."""
    return center_y + (739 - 10) / 2 * s


def main():
    OUT.mkdir(exist_ok=True)

    # favicon 64: rounded Night tile, 54px-wide wordmark, centred
    s64 = 54.0 / W
    fav = svg_wordmark(s64, 5, baseline_for_center(32, s64), (64, 64), NIGHT, rx=14)
    (OUT / "favicon.svg").write_text(fav)
    cairosvg.svg2png(bytestring=fav.encode(), write_to=str(OUT / "favicon-16.png"),
                     output_width=16, output_height=16)
    cairosvg.svg2png(bytestring=fav.encode(), write_to=str(OUT / "favicon-32.png"),
                     output_width=32, output_height=32)

    # apple-touch-icon 180: solid ground, square (iOS rounds it)
    s180 = 140.0 / W
    app = svg_wordmark(s180, 20, baseline_for_center(90, s180), (180, 180), NIGHT)
    cairosvg.svg2png(bytestring=app.encode(), write_to=str(OUT / "apple-touch-icon.png"),
                     output_width=180, output_height=180)

    # og:image 1200x630: page-like deep teal gradient + big wordmark
    sog = 900.0 / W
    og = svg_wordmark(sog, 150, baseline_for_center(315, sog), (1200, 630), NIGHT, bg_grad=True)
    cairosvg.svg2png(bytestring=og.encode(), write_to=str(OUT / "og-image.png"),
                     output_width=1200, output_height=630)

    print("public/:", ", ".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
