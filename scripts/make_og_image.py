import os
import math
import random
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageEnhance

OUT_OG = os.path.abspath("docs/og-image.jpg")
OUT_TOUCH = os.path.abspath("docs/apple-touch-icon.png")
COVER_PATH = os.path.abspath("docs/pages/read/0.webp")
PAGE1_PATH = os.path.abspath("docs/pages/read/1.webp")

# 2x supersampling for silky-smooth anti-aliased edges and typography
S = 2
W, H = 1200 * S, 630 * S

def load_font(candidates, size):
    for name in candidates:
        path = os.path.join(r"C:\Windows\Fonts", name)
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()

def make_background(w, h):
    # Warm espresso-walnut radial gradient with subtle golden halo on the right (behind the notebook)
    base = Image.new("RGB", (w, h), (26, 20, 16))
    # Work at low res and upscale smoothly for fast, band-free gradient
    gw, gh = 300, 158
    grad = Image.new("RGB", (gw, gh))
    px = grad.load()
    for y in range(gh):
        ny = y / (gh - 1)
        for x in range(gw):
            nx = x / (gw - 1)
            # Soft vertical vignette
            edge_v = abs(ny - 0.48) * 1.4
            # Warm amber glow centered behind the notebook (x ~ 0.72, y ~ 0.50)
            dg = math.hypot((nx - 0.72) * 1.35, ny - 0.50)
            glow = max(0.0, 1.0 - dg * 1.35) ** 2.1
            # Subtle warm wash behind text on left
            dt = math.hypot((nx - 0.24) * 1.1, ny - 0.46)
            tglow = max(0.0, 1.0 - dt * 1.2) ** 2.4

            r = 24 + 46 * glow + 16 * tglow - 9 * edge_v
            g = 18 + 34 * glow + 12 * tglow - 7 * edge_v
            b = 14 + 20 * glow + 8 * tglow - 5 * edge_v
            px[x, y] = (
                max(10, min(255, int(r))),
                max(8, min(255, int(g))),
                max(6, min(255, int(b))),
            )
    bg = grad.resize((w, h), Image.Resampling.BICUBIC)

    # Subtle tactile archival grain
    rng = random.Random(1955)
    noise = Image.new("L", (gw, gh))
    noise.putdata([rng.randint(120, 136) for _ in range(gw * gh)])
    noise = noise.resize((w, h), Image.Resampling.BILINEAR)
    # Blend very gently
    grain_rgb = Image.merge("RGB", (noise, noise, noise))
    bg = Image.blend(bg, grain_rgb, 0.03)
    return bg.convert("RGBA")

def prepare_page_card(path, target_h, angle_deg, warm_boost=1.0, brightness=1.0):
    im = Image.open(path).convert("RGB")
    if warm_boost != 1.0:
        im = ImageEnhance.Contrast(im).enhance(warm_boost)
    if brightness != 1.0:
        im = ImageEnhance.Brightness(im).enhance(brightness)

    tw = round(im.width * (target_h / im.height))
    im = im.resize((tw, target_h), Image.Resampling.LANCZOS)

    # Add delicate rounded corner mask & subtle aged-cream paper edge
    pad = 2 * S
    card = Image.new("RGBA", (tw + pad * 2, target_h + pad * 2), (0, 0, 0, 0))
    border_layer = Image.new("RGBA", card.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(border_layer)
    r = 4 * S
    bd.rounded_rectangle((0, 0, card.width - 1, card.height - 1), radius=r, fill=(214, 198, 168, 255))
    card.alpha_composite(border_layer)

    mask = Image.new("L", (tw, target_h), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, tw - 1, target_h - 1), radius=max(2, r - pad // 2), fill=255)
    card.paste(im.convert("RGBA"), (pad, pad), mask)

    # Rotate with bicubic & expand canvas
    rot = card.rotate(angle_deg, resample=Image.Resampling.BICUBIC, expand=True)

    # Build soft realistic multi-layer drop shadow
    spad = 48 * S
    shadow_canvas = Image.new("RGBA", (rot.width + spad * 2, rot.height + spad * 2), (0, 0, 0, 0))
    alpha = rot.split()[3]
    dark_shape = Image.new("RGBA", rot.size, (8, 5, 3, 210))
    dark_shape.putalpha(alpha)

    # Wide ambient shadow
    s1 = Image.new("RGBA", shadow_canvas.size, (0, 0, 0, 0))
    s1.paste(dark_shape, (spad + 12 * S, spad + 22 * S), dark_shape)
    s1 = s1.filter(ImageFilter.GaussianBlur(26 * S))
    shadow_canvas.alpha_composite(s1)

    # Tighter contact shadow
    s2 = Image.new("RGBA", shadow_canvas.size, (0, 0, 0, 0))
    s2.paste(dark_shape, (spad + 4 * S, spad + 9 * S), dark_shape)
    s2 = s2.filter(ImageFilter.GaussianBlur(10 * S))
    s2.putalpha(s2.split()[3].point(lambda p: int(p * 0.55)))
    shadow_canvas.alpha_composite(s2)

    shadow_canvas.alpha_composite(rot, (spad, spad))
    return shadow_canvas

def draw_tracked_text(draw, xy, text, font, fill, tracking=0):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        bbox = draw.textbbox((x, y), ch, font=font)
        x += (bbox[2] - bbox[0]) + tracking

def draw_frame_ornaments(canvas):
    ov = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    gold_line = (209, 171, 114, 92)
    gold_bright = (218, 182, 126, 165)

    m1 = 26 * S
    m2 = 34 * S
    d.rectangle((m1, m1, W - m1, H - m1), outline=gold_line, width=2 * S)
    d.rectangle((m2, m2, W - m2, H - m2), outline=(209, 171, 114, 46), width=1 * S)

    # Subtle L-shaped archival corner ticks
    c = 16 * S
    corners = [
        (m1, m1, 1, 1),
        (W - m1, m1, -1, 1),
        (m1, H - m1, 1, -1),
        (W - m1, H - m1, -1, -1),
    ]
    for cx, cy, dx, dy in corners:
        d.line((cx, cy, cx + dx * c, cy), fill=gold_bright, width=3 * S)
        d.line((cx, cy, cx, cy + dy * c), fill=gold_bright, width=3 * S)

    canvas.alpha_composite(ov)

def make_og_image():
    canvas = make_background(W, H)
    draw_frame_ornaments(canvas)

    # Right side: Fanned real notebook pages framed cleanly inside double gold border
    # Back page: Page 1 (rich handwritten cursive)
    page1 = prepare_page_card(PAGE1_PATH, target_h=int(428 * S), angle_deg=-9.0, warm_boost=1.08, brightness=0.88)
    canvas.alpha_composite(page1, (int(788 * S), int(48 * S)))

    # Front page: Iconic Cover (0.webp) — upright with slight organic tilt
    cover = prepare_page_card(COVER_PATH, target_h=int(456 * S), angle_deg=3.0, warm_boost=1.12, brightness=1.00)
    canvas.alpha_composite(cover, (int(668 * S), int(34 * S)))

    # Very soft dark gradient veil on left side so typography has extraordinary contrast
    veil = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    vd = ImageDraw.Draw(veil)
    for x in range(0, int(710 * S), 4):
        t = x / (710 * S)
        a = int(130 * max(0.0, 1.0 - t) ** 1.7)
        vd.line((x, 0, x, H), fill=(20, 15, 11, a), width=4)
    canvas.alpha_composite(veil)

    # Left side typography
    d = ImageDraw.Draw(canvas)
    f_eyebrow = load_font(["segoeuib.ttf", "arialbd.ttf"], 17 * S)
    f_title = load_font(["georgiab.ttf", "palab.ttf", "timesbd.ttf"], 92 * S)
    f_sub = load_font(["georgiai.ttf", "palai.ttf", "timesi.ttf"], 36 * S)
    f_meta = load_font(["georgia.ttf", "pala.ttf", "times.ttf"], 22 * S)
    f_pill = load_font(["segoeuib.ttf", "arialbd.ttf"], 16 * S)

    gold = (218, 179, 118, 255)
    cream = (248, 240, 226, 255)
    sand = (212, 196, 174, 242)
    muted_sand = (182, 165, 142, 235)

    x0 = 86 * S

    # Eyebrow
    draw_tracked_text(d, (x0, 96 * S), "DİJİTAL ARŞİV  ·  23 NİSAN 1955", f_eyebrow, gold, tracking=3.2 * S)

    # Elegant gold accent rule
    d.line((x0, 136 * S, x0 + 92 * S, 136 * S), fill=gold, width=3 * S)
    d.ellipse((x0 + 100 * S, 132 * S, x0 + 108 * S, 140 * S), fill=gold)

    # Main Title: İbrahim / Azaklı
    d.text((x0 - 2 * S, 158 * S), "İbrahim", font=f_title, fill=cream)
    d.text((x0 - 2 * S, 254 * S), "Azaklı", font=f_title, fill=cream)

    # Italic Subtitle
    d.text((x0, 368 * S), "El Yazması Defter", font=f_sub, fill=gold)

    # Heritage provenance
    d.text((x0, 434 * S), "T.C.G. Sultanhisar  ·  As.sb. Gölcük", font=f_meta, fill=sand)
    d.text((x0, 466 * S), "Rize – Pazar", font=f_meta, fill=muted_sand)

    # Refined archival pill badge drawn on RGBA overlay so transparency composites properly
    pill_text = "360 Sayfa  ·  Orijinal Tarama"
    pb = d.textbbox((0, 0), pill_text, font=f_pill)
    tw_p = pb[2] - pb[0]
    th_p = pb[3] - pb[1]
    px1, py1 = x0, 514 * S
    px2, py2 = px1 + tw_p + 44 * S, py1 + 44 * S
    pill_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    pd = ImageDraw.Draw(pill_layer)
    pd.rounded_rectangle(
        (px1, py1, px2, py2),
        radius=22 * S,
        fill=(218, 179, 118, 36),
        outline=(218, 179, 118, 155),
        width=2 * S,
    )
    canvas.alpha_composite(pill_layer)
    d = ImageDraw.Draw(canvas)
    d.text((px1 + 22 * S, py1 + (44 * S - th_p) / 2 - pb[1]), pill_text, font=f_pill, fill=cream)

    # Downsample 2x -> 1200x630 and save optimized JPEG (< 200 KB for instant WhatsApp loading)
    final = canvas.convert("RGB").resize((1200, 630), Image.Resampling.LANCZOS)
    final.save(OUT_OG, "JPEG", quality=86, optimize=True, progressive=True)
    size_kb = os.path.getsize(OUT_OG) / 1024
    print(f"Saved {OUT_OG}: {final.size}, {size_kb:.1f} KB")

def make_apple_touch_icon():
    size = 180
    ss = 4
    big = Image.new("RGB", (size * ss, size * ss), (36, 28, 21))
    d = ImageDraw.Draw(big)
    d.rounded_rectangle(
        (14 * ss, 14 * ss, (size - 14) * ss, (size - 14) * ss),
        radius=30 * ss,
        outline=(218, 179, 118),
        width=3 * ss,
    )
    f_mono = load_font(["georgiab.ttf", "palab.ttf"], 72 * ss)
    text = "İA"
    bb = d.textbbox((0, 0), text, font=f_mono)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    d.text(
        ((size * ss - tw) / 2 - bb[0], (size * ss - th) / 2 - bb[1] - 4 * ss),
        text,
        font=f_mono,
        fill=(248, 240, 226),
    )
    im = big.resize((size, size), Image.Resampling.LANCZOS)
    im.save(OUT_TOUCH, "PNG", optimize=True)
    print(f"Saved {OUT_TOUCH}: {os.path.getsize(OUT_TOUCH)/1024:.1f} KB")

if __name__ == "__main__":
    make_og_image()
    make_apple_touch_icon()
