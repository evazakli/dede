import os, re, json, time
from concurrent.futures import ProcessPoolExecutor, as_completed
from PIL import Image

SRC_DIR = os.path.abspath("Scanned Documents")
OUT_DIR = os.path.abspath("docs")
READ_DIR = os.path.join(OUT_DIR, "pages", "read")
THUMB_DIR = os.path.join(OUT_DIR, "pages", "thumb")
DATA_DIR = os.path.join(OUT_DIR, "data")

READ_WIDTH = 1200      # crisp handwriting even zoomed on desktop/Retina
WEBP_FALLBACK_W = 1000 # fallback for older browsers without AVIF
THUMB_WIDTH = 200      # drawer thumbnails (tiny ~5-7 KB)

def sort_key(filename):
    base = os.path.splitext(filename)[0]
    parts = [int(p) if p.isdigit() else p for p in re.split(r"(\d+)", base)]
    return parts

def detect_crop_box(im):
    """Detect aged notebook paper inside white scanner bed, with generous safety margins."""
    w, h = im.size
    sw, sh = 170, 234
    small = im.resize((sw, sh), Image.Resampling.BILINEAR)
    px = small.load()

    # Warm/aged paper or dark ink; skip x < 10 (left black scanner bar)
    col_hits = [
        0 if x < 10 else sum(1 for y in range(sh) if (px[x, y][0] - px[x, y][2] >= 15 and px[x, y][1] > 120))
        for x in range(sw)
    ]
    row_hits = [
        sum(1 for x in range(40, sw) if (px[x, y][0] - px[x, y][2] >= 15 and px[x, y][1] > 120))
        for y in range(sh)
    ]

    xv = [x for x, c in enumerate(col_hits) if c > sh * 0.25]
    yv = [y for y, c in enumerate(row_hits) if c > (sw - 40) * 0.35]

    scale_x = w / sw
    scale_y = h / sh

    # Safe fallback if detection fails
    if not xv or not yv:
        return (280, 0, w, min(h, 1950))

    # Clamp to verified safe range so we never clip content or include left black bar
    x0 = max(250, min(460, int(xv[0] * scale_x) - 18))
    y0 = 0
    x1 = w  # handwriting occasionally reaches right edge
    y1 = min(h, max(1880, min(2000, int((yv[-1] + 1) * scale_y) + 22)))
    return (x0, y0, x1, y1)

def process_one(args):
    idx, filename = args
    base = os.path.splitext(filename)[0]
    safe_id = base.replace(".", "_")
    src_path = os.path.join(SRC_DIR, filename)

    im = Image.open(src_path).convert("RGB")
    box = detect_crop_box(im)
    crop = im.crop(box)
    cw, ch = crop.size

    # Read tier: AVIF (primary, razor sharp & tiny)
    rw = min(READ_WIDTH, cw)
    rh = round(ch * rw / cw)
    read_img = crop.resize((rw, rh), Image.Resampling.LANCZOS)
    avif_path = os.path.join(READ_DIR, f"{safe_id}.avif")
    read_img.save(avif_path, "AVIF", quality=46, speed=6)

    # Read tier: WebP (fallback for older browsers)
    ww = min(WEBP_FALLBACK_W, cw)
    wh = round(ch * ww / cw)
    webp_img = crop.resize((ww, wh), Image.Resampling.LANCZOS)
    webp_path = os.path.join(READ_DIR, f"{safe_id}.webp")
    webp_img.save(webp_path, "WEBP", quality=64, method=4)

    # Thumbnail tier: WebP (drawer grid)
    thw = THUMB_WIDTH
    thh = round(ch * thw / cw)
    thumb_img = crop.resize((thw, thh), Image.Resampling.LANCZOS)
    thumb_path = os.path.join(THUMB_DIR, f"{safe_id}.webp")
    thumb_img.save(thumb_path, "WEBP", quality=54, method=5)

    meta = {
        "id": safe_id,
        "label": "Kapak" if base == "0" else base,
        "w": rw,
        "h": rh,
    }
    if base == "0":
        meta["note"] = "İç kapak — 23 Nisan 1955, Gölcük"
    elif base == "151":
        meta["note"] = "Kırmızı not: Sayfa numarası hatası — devamı 151.1"
    elif base == "151.1":
        meta["note"] = "151 ve 152. sayfalar arasında ek sayfa (151.1)"
    elif base == "349":
        meta["note"] = "Yazarın notu: Hatalı numaralandırma (345 olması lazım)"
    elif base == "362":
        meta["note"] = "Birinci defterin sonu — \"Devamı ikinci defterde\""

    return (
        idx,
        meta,
        os.path.getsize(avif_path),
        os.path.getsize(webp_path),
        os.path.getsize(thumb_path),
    )

def main():
    t0 = time.time()
    os.makedirs(READ_DIR, exist_ok=True)
    os.makedirs(THUMB_DIR, exist_ok=True)
    os.makedirs(DATA_DIR, exist_ok=True)

    files = sorted(
        [f for f in os.listdir(SRC_DIR) if f.lower().endswith((".jpg", ".jpeg", ".png"))],
        key=sort_key,
    )
    print(f"Found {len(files)} images. First 5: {files[:5]}, Last 5: {files[-5:]}")

    results = [None] * len(files)
    tot_avif = tot_webp = tot_thumb = 0
    done = 0

    with ProcessPoolExecutor(max_workers=max(2, (os.cpu_count() or 4) - 1)) as ex:
        futs = [ex.submit(process_one, (i, f)) for i, f in enumerate(files)]
        for fut in as_completed(futs):
            idx, meta, sa, sw, st = fut.result()
            results[idx] = meta
            tot_avif += sa
            tot_webp += sw
            tot_thumb += st
            done += 1
            if done % 60 == 0 or done == len(files):
                print(f"  Progress: {done}/{len(files)} ({time.time() - t0:.1f}s)")

    manifest = {
        "title": "İbrahim Azaklı — El Yazması Defter",
        "subtitle": "23 Nisan 1955 • T.C.G. Sultanhisar • Gölcük",
        "author": "İbrahim Azaklı",
        "year": 1955,
        "count": len(results),
        "pages": results,
    }
    manifest_path = os.path.join(DATA_DIR, "pages.json")
    with open(manifest_path, "w", encoding="utf-8") as fp:
        json.dump(manifest, fp, ensure_ascii=False, separators=(",", ":"))

    dt = time.time() - t0
    print(f"\nDone in {dt:.1f}s!")
    print(f"  AVIF read  total: {tot_avif/1024/1024:.2f} MB (avg {tot_avif/len(files)/1024:.1f} KB/page)")
    print(f"  WebP read  total: {tot_webp/1024/1024:.2f} MB (avg {tot_webp/len(files)/1024:.1f} KB/page)")
    print(f"  WebP thumb total: {tot_thumb/1024/1024:.2f} MB (avg {tot_thumb/len(files)/1024:.1f} KB/page)")
    print(f"  Combined   total: {(tot_avif+tot_webp+tot_thumb)/1024/1024:.2f} MB")
    print(f"  pages.json size:  {os.path.getsize(manifest_path)/1024:.1f} KB")

if __name__ == "__main__":
    main()
