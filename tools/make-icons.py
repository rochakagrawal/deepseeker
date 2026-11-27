"""Render the DeepSeeker app icons.

The mark is a coral gradient tile with a white lens: an outer ring and an
off-centre pupil, which reads as "seeker" at 40 px and still looks deliberate
at 512 px. Everything is drawn at 4x and downsampled so the edges stay clean.
"""

from PIL import Image, ImageDraw, ImageFilter

S = 4  # supersample factor


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, start, end):
    """Diagonal gradient, cheap and smooth enough at this size."""
    img = Image.new("RGB", (size, size))
    pixels = img.load()
    for y in range(size):
        for x in range(size):
            t = (x / (size - 1) * 0.55) + (y / (size - 1) * 0.45)
            pixels[x, y] = lerp(start, end, t)
    return img


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def build(size, padding_ratio=0.0, rounded=True):
    """padding_ratio > 0 shrinks the art for a maskable icon."""
    canvas = size * S
    inner = int(canvas * (1 - 2 * padding_ratio))
    offset = (canvas - inner) // 2

    tile = gradient(inner, (255, 92, 92), (255, 158, 104))
    radius = int(inner * 0.225)
    mask = rounded_mask(inner, radius)

    # Soft top-left highlight so the tile is not a flat block.
    highlight = Image.new("L", (inner, inner), 0)
    ImageDraw.Draw(highlight).ellipse(
        (-inner * 0.35, -inner * 0.55, inner * 0.85, inner * 0.6), fill=52
    )
    highlight = highlight.filter(ImageFilter.GaussianBlur(inner * 0.06))
    tile = Image.composite(Image.new("RGB", (inner, inner), (255, 255, 255)), tile, highlight.point(lambda v: v))

    tile.putalpha(mask if rounded else Image.new("L", (inner, inner), 255))

    # The mark: ring + pupil + two ripple arcs.
    art = Image.new("RGBA", (inner, inner), (0, 0, 0, 0))
    draw = ImageDraw.Draw(art)
    cx, cy = inner / 2, inner * 0.47
    ring_r = inner * 0.235
    stroke = max(2, int(inner * 0.045))

    # A faint drop shadow under the ring keeps it from looking pasted on.
    shadow = Image.new("RGBA", (inner, inner), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        (cx - ring_r, cy - ring_r + inner * 0.012, cx + ring_r, cy + ring_r + inner * 0.012),
        outline=(0, 0, 0, 90),
        width=stroke,
    )
    art = Image.alpha_composite(art, shadow.filter(ImageFilter.GaussianBlur(inner * 0.012)))

    draw = ImageDraw.Draw(art)
    draw.ellipse(
        (cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r),
        outline=(255, 255, 255, 255),
        width=stroke,
    )
    pupil_r = inner * 0.088
    draw.ellipse(
        (cx - pupil_r, cy - pupil_r, cx + pupil_r, cy + pupil_r),
        fill=(255, 255, 255, 255),
    )

    # Ripples to the lower right: the "seeking" part.
    for index, scale in enumerate((0.34, 0.44)):
        r = inner * scale
        box = (cx - r, cy - r, cx + r, cy + r)
        draw.arc(box, start=302, end=358, fill=(255, 255, 255, 210 - index * 70), width=max(2, int(inner * 0.03)))

    tile = tile.convert("RGBA")
    tile.alpha_composite(art)
    canvas_img = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    canvas_img.alpha_composite(tile, (offset, offset))
    return canvas_img.resize((size, size), Image.LANCZOS)


def save(image, path):
    image.save(path, optimize=True)
    print(path, image.size)


save(build(180, rounded=False), "icon-180.png")
save(build(192), "icon-192.png")
save(build(512), "icon-512.png")
save(build(512, 0.12), "icon-maskable-512.png")
