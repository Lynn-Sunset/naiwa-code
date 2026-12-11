"""Pack the Naiwa panel's RGBA frames into indexed rasters for terminal quadrant blocks."""
import base64
import json
import sys
from pathlib import Path
from PIL import Image, ImageFilter

source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "assets" / "pet"
dest = Path(__file__).resolve().parents[1] / "assets" / "portraits.json"


def load_animated(path: Path, sample_count: int | None = None, start: int = 0, end: int | None = None):
    frames = []
    with Image.open(path) as image:
        total = getattr(image, "n_frames", 1)
        lo = max(0, min(total - 1, start))
        hi = total if end is None else max(lo + 1, min(total, end))
        if sample_count and (hi - lo) > sample_count:
            indices = [lo + round(i * (hi - lo - 1) / (sample_count - 1)) for i in range(sample_count)]
        else:
            indices = list(range(lo, hi))
        for index in indices:
            image.seek(index)
            frames.append(image.convert("RGBA"))
    return frames


def load_strip(path: Path):
    with Image.open(path) as image:
        rgba = image.convert("RGBA")
        h = rgba.size[1]
        count = max(1, rgba.size[0] // h)
        return [rgba.crop((i * h, 0, (i + 1) * h, h)) for i in range(count)]


def pack_pose(frames, top_pad_ratio=0.0):
    boxes = [f.getchannel("A").point(lambda a: 255 if a >= 96 else 0).getbbox() for f in frames]
    boxes = [b for b in boxes if b]
    x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
    x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
    if top_pad_ratio > 0:
        pad = round((y1 - y0) * top_pad_ratio)
        y0 = max(0, y0 - pad)
    scale = 144 / max(x1 - x0, y1 - y0)
    size = (max(1, round((x1 - x0) * scale)), max(1, round((y1 - y0) * scale)))
    rasters = []
    for frame in frames:
        sample = frame.crop((x0, y0, x1, y1)).resize(size, Image.Resampling.LANCZOS)
        rgb = sample.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.8, percent=90, threshold=2))
        indexed = rgb.quantize(colors=80, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        colors = indexed.getpalette()
        pixels = bytes(index + 1 if alpha >= 72 else 0
                       for index, alpha in zip(indexed.tobytes(), sample.getchannel("A").tobytes()))
        palette = ["#%02x%02x%02x" % tuple(colors[i:i+3]) for i in range(0, len(colors), 3)]
        rasters.append({"palette": palette, "pixels": base64.b64encode(pixels).decode("ascii")})
    return {"width": size[0], "height": size[1], "frames": rasters}


hop_frames = load_animated(source / "hop.webp")
hop_still = load_animated(source / "hop-still.webp")
laugh_still = load_animated(source / "laugh-still.webp")
calm_frames = load_animated(source / "laugh.webp", sample_count=7, start=0, end=38)
laugh_frames = load_animated(source / "laugh.webp", sample_count=14, start=55, end=355)
roll_frames = load_animated(source / "laugh.webp", sample_count=10, start=392, end=437)
fold_still = [Image.open(source.parent / "film-cast" / "fold.png").convert("RGBA")]

portraits = {
    "idle": pack_pose(calm_frames),
    "hop": pack_pose(hop_still + hop_frames),
    "thinking": pack_pose(fold_still),
    "tool": pack_pose(load_animated(source / "cycle.webp")),
    "fish": pack_pose(load_animated(source / "fish.webp")),
    "tea": pack_pose(load_animated(source / "tea.webp"), top_pad_ratio=0.10),
    "sleep": pack_pose(load_animated(source / "sleep.webp"), top_pad_ratio=0.10),
    "sing": pack_pose(load_animated(source / "sing.webp"), top_pad_ratio=0.06),
    "stretch": pack_pose(load_animated(source / "stretch.webp")),
    "roll": pack_pose(roll_frames),
    "done": pack_pose(laugh_still + laugh_frames),
    "celebrate": pack_pose(load_strip(source / "celebrate.webp")),
}

dest.parent.mkdir(exist_ok=True)
dest.write_text(json.dumps(portraits, separators=(",", ":")) + "\n", encoding="utf-8")
for k, v in portraits.items():
    print(f"{k:10s} {v['width']}x{v['height']} frames={len(v['frames'])}")
print("total bytes:", dest.stat().st_size)
