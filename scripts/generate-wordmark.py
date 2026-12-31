#!/usr/bin/env python3
"""Regenerate src/wordmark.ts from the OFL-licensed Zilla Slab SemiBold TTF.

Extracts the glyph outlines for "inwave", removes the i-dot contour and
replaces it with a wave-curl stroke (docs/brand.md §1), then emits the path
data as a TypeScript module consumed by src/scene.ts (deck texture) and the
inline corner SVG in index.html.

Requires: pip install fonttools
Font:     ZillaSlab-SemiBold.ttf (Google Fonts, SIL OFL 1.1), default path
          ./third-party/ZillaSlab-SemiBold.ttf — override with ZILLA_TTF env.

Run:  python3 scripts/generate-wordmark.py
"""
import json
import os
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.misc.transform import Transform

ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = Path(os.environ.get("ZILLA_TTF", ROOT / "third-party/ZillaSlab-SemiBold.ttf"))
TEXT = "inwave"

CURL_D = ("M 74 572 C 82 652 138 698 198 688 "
          "C 258 678 292 634 283 592 "
          "C 274 554 234 546 213 570 "
          "C 200 585 210 606 232 604")
CURL_WIDTH = 52          # font units, round caps + joins

font = TTFont(str(FONT_PATH))
upem = font["head"].unitsPerEm
assert upem == 1000, f"unexpected upem {upem}"
glyphset = font.getGlyphSet()
cmap = font.getBestCmap()
hmtx = font["hmtx"]


def glyph_path(ch, xoff, skip_dot=False):
    # Record the raw contours first, then replay only the wanted ones —
    # a contour must be dropped as a whole, after it has been read fully.
    rec = RecordingPen()
    glyphset[cmap[ord(ch)]].draw(rec)
    contours, cur = [], []
    for op, args in rec.value:
        cur.append((op, args))
        if op == "closePath":
            contours.append(cur)
            cur = []
    if cur:
        contours.append(cur)
    sp = SVGPathPen(glyphset, ntos=lambda v: f"{v:.1f}")
    for contour in contours:
        if skip_dot:
            ys = [p[1] for op, args in contour for p in args if isinstance(p, tuple)]
            if ys and min(ys) > 500:
                continue  # the i-dot (stem tops out at 449)
        tp = TransformPen(sp, Transform(1, 0, 0, 1, xoff, 0))
        for op, args in contour:
            getattr(tp, op)(*args)
    return sp.getCommands()


x = 0.0
advances = {}
letters = []
for ch in TEXT:
    advances[ch] = hmtx[cmap[ord(ch)]][0]
    d = glyph_path(ch, x, skip_dot=(ch == "i"))
    if d:
        letters.append(d)
    x += advances[ch]
letters_d = " ".join(letters)
total_width = int(x)

# tight bounds: i stem only (dot removed) + letters + curl swept area
x0, y0, x1, y1 = 1e9, 1e9, -1e9, -1e9
x = 0.0
for ch in TEXT:
    bp = BoundsPen(glyphset)
    tp = TransformPen(bp, Transform(1, 0, 0, 1, x, 0))
    glyphset[cmap[ord(ch)]].draw(tp)
    b = bp.bounds
    if ch == "i":
        b = (x + 29, 0, x + 273, 449)  # stem contour bounds (dot removed)
    if b:
        x0, y0 = min(x0, b[0]), min(y0, b[1])
        x1, y1 = max(x1, b[2]), max(y1, b[3])
    x += advances[ch]
# curl stroke swept region (centreline +- half width, round caps)
hw = CURL_WIDTH / 2
# curl extents (hand-set from CURL_D control points)
x0 = min(x0, 74 - hw); y0 = min(y0, 546 - hw)
x1 = max(x1, 292 + hw); y1 = max(y1, 698 + hw)

ts = f'''// Generated wordmark outlines — "inwave" set in Zilla Slab SemiBold
// (Google Fonts, SIL Open Font Licence 1.1; (c) The Mozilla Foundation and
// Typotheque). Extracted from {FONT_PATH.name} with fontTools by
// scripts/generate-wordmark.py — do not edit the path data by hand.
// The i-dot contour is removed; a wave-curl stroke (brand.md §1) replaces it.
// Coordinates are font units (upem {upem}, y-up, baseline at y=0); the word
// advances from x=0 to x={total_width}. Tight bounds: [{x0:.0f}, {y0:.0f}, {x1:.0f}, {y1:.0f}].

/** Letters i n w a v e (i-dot contour removed), one combined fill path. */
export const WORDMARK_LETTERS_D = [
'''
# Wrap at spaces and KEEP the trailing space on every chunk, so the
# runtime .join("") reproduces the exact path data.
lines = []
cur = ""
for word in letters_d.split(" "):
    if cur and len(cur) + 1 + len(word) > 96:
        lines.append(cur)
        cur = word
    else:
        cur = f"{cur} {word}".strip()
if cur:
    lines.append(cur)
for i, line in enumerate(lines):
    sep = " " if i < len(lines) - 1 else ""
    ts += f'  "{line}{sep}" +\n'
ts = ts[:-4] + '"\n].join("");\n\n'  # drop the trailing ` +` and re-close the string
ts += f'''/** Wave-curl i-dot: crest pitching forward toward the "n" (stroke centreline). */
export const WORDMARK_CURL_D = "{CURL_D}";

/** Curl stroke width, font units (round caps + joins). */
export const WORDMARK_CURL_WIDTH = {CURL_WIDTH};

/** Tight bounds of letters + curl: [x0, y0, x1, y1], y-up font units. */
export const WORDMARK_BOUNDS = [{x0:.0f}, {y0:.0f}, {x1:.0f}, {y1:.0f}] as const;

/** Design-space advance width of the word, font units. */
export const WORDMARK_WIDTH = {total_width};
'''

out = ROOT / "src/wordmark.ts"
out.write_text(ts)
meta = {"lettersD": letters_d, "curlD": CURL_D, "bounds": [x0, y0, x1, y1],
        "width": total_width, "upem": upem}
(ROOT / "scripts" / "wordmark.json").write_text(json.dumps(meta, indent=1))
print(f"wrote {out} ({out.stat().st_size} bytes), advance width {total_width}")
