"""Bake 16x16 'G' masks for vision.js so every device matches the same shapes.
Usage: python3 tools/make-templates.py   (prints a JS array of 64-char hex strings)"""
import sys
from PIL import Image, ImageDraw, ImageFont
FONTS = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/truetype/google-fonts/ofl/cardo/Cardo-Bold.ttf",
  "/usr/share/fonts/truetype/google-fonts/ofl/cardo/Cardo-Regular.ttf",
  "/usr/share/fonts/truetype/crosextra/Caladea-Bold.ttf",
]
out = []
for path in FONTS:
    font = ImageFont.truetype(path, 144)
    im = Image.new("L", (260, 260), 0)
    ImageDraw.Draw(im).text((30, 30), "G", fill=255, font=font)
    l, t, r, b = im.point(lambda v: 255 if v > 100 else 0).getbbox()
    r -= 1; b -= 1
    px = im.load()
    bits = ""
    for i in range(256):
        x = l + round((i % 16) * (r - l) / 15); y = t + round((i // 16) * (b - t) / 15)
        bits += "1" if px[x, y] > 100 else "0"
    out.append("%064x" % int(bits, 2))
print("[" + ",".join("'%s'" % s for s in out) + "]")
