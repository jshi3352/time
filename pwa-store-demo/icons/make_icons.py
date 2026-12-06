#!/usr/bin/env python3
"""PWA 스토어 데모용 아이콘 생성 (192/512 PNG, maskable 여백 포함)"""
from PIL import Image, ImageDraw, ImageFont
import os

OUT = os.path.dirname(os.path.abspath(__file__))
FONT = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.otf"

def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m

def gradient(size, c1, c2):
    img = Image.new("RGB", (size, size), c1)
    top = Image.new("RGB", (size, size), c2)
    mask = Image.new("L", (size, size))
    md = ImageDraw.Draw(mask)
    for y in range(size):
        md.line([(0, y), (size, y)], fill=int(255 * y / size))
    img.paste(top, (0, 0), mask)
    return img

def make(path, size, c1, c2, glyph, glyph_scale=0.52, radius_ratio=0.22, inset=0):
    img = gradient(size, c1, c2)
    if inset:
        img = Image.new("RGB", (size, size), c1)
        inner = gradient(size - inset * 2, c1, c2)
        img.paste(inner, (inset, inset))
    mask = rounded_mask(size, int(size * radius_ratio))
    d = ImageDraw.Draw(img)
    if glyph:
        fs = int(size * glyph_scale)
        font = ImageFont.truetype(FONT, fs)
        bbox = d.textbbox((0, 0), glyph, font=font)
        w = bbox[2] - bbox[0]
        h = bbox[3] - bbox[1]
        x = (size - w) / 2 - bbox[0]
        y = (size - h) / 2 - bbox[1]
        d.text((x, y), glyph, font=font, fill="white", stroke_width=max(1, size // 160), stroke_fill="white")
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    out.save(path, "PNG")

# 스토어 아이콘: 4칸 그리드 글리프를 직접 그린다
def store_icon(path, size):
    img = gradient(size, "#4f46e5", "#7c3aed")
    d = ImageDraw.Draw(img)
    s = size
    pad = int(s * 0.24)
    gap = int(s * 0.06)
    cell = (s - pad * 2 - gap) // 2
    r = int(cell * 0.28)
    for i, (x, y) in enumerate([(pad, pad), (pad + cell + gap, pad),
                                (pad, pad + cell + gap), (pad + cell + gap, pad + cell + gap)]):
        alpha = 255 if i != 3 else 150
        layer = Image.new("RGBA", (cell, cell), (255, 255, 255, alpha))
        m = rounded_mask(cell, r)
        img.paste(layer, (x, y), m)
    mask = rounded_mask(size, int(size * 0.22))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    out.save(path, "PNG")

for size in (192, 512):
    store_icon(os.path.join(OUT, f"store-{size}.png"), size)
    store_icon(os.path.join(OUT, f"store-maskable-{size}.png"), size)

apps = {
    "gongsudiary": ("#4f46e5", "#6366f1", "공"),
    "happy-bunsik": ("#ea580c", "#f97316", "분"),
    "salon-bom": ("#db2777", "#f472b6", "봄"),
    "today-workout": ("#0d9488", "#2dd4bf", "운"),
    "laundry": ("#1d4ed8", "#3b82f6", "세"),
}
for key, (c1, c2, glyph) in apps.items():
    for size in (192, 512):
        make(os.path.join(OUT, f"app-{key}-{size}.png"), size, c1, c2, glyph)

# 파비콘
make(os.path.join(OUT, "favicon.png"), 64, "#4f46e5", "#7c3aed", "앱", glyph_scale=0.5, radius_ratio=0.26)
print("done")
