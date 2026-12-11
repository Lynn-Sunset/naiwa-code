"""Prepare the two extra cast assets from the Punk fold plate and the Naiwa laugh clip."""
import argparse
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

DEST = Path(__file__).resolve().parents[1] / "assets" / "film-cast"


def crossed_arms(path):
    with Image.open(path) as plate:
        rgb = plate.convert("RGB")
    # The plate has a neutral studio backdrop. Flood from its edge so dark pupils,
    # the smile, and the spaces between the folded arms retain their original colors.
    r, g, b = rgb.split()
    high = ImageChops.lighter(ImageChops.lighter(r, g), b)
    low = ImageChops.darker(ImageChops.darker(r, g), b)
    mask = ImageChops.subtract(high, low).point(lambda value: 255 if value >= 18 else 0)
    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    ImageDraw.floodfill(mask, (0, 0), 128)
    mask = mask.point(lambda value: 0 if value == 128 else 255)
    rgb.putalpha(mask)
    cutout = rgb.crop(mask.getbbox())
    cutout.thumbnail((192, 192), Image.Resampling.LANCZOS)
    cutout.save(DEST / "fold.png", optimize=True)


def belly_laugh(path):
    # Sample five consecutive seconds at the film's 8 fps using actual WebP timings.
    targets = [650 + 125 * i for i in range(40)]
    samples = []
    elapsed = 0
    with Image.open(path) as clip:
        for i in range(clip.n_frames):
            clip.seek(i)
            frame = clip.convert("RGBA")
            elapsed += clip.info["duration"]
            while len(samples) < len(targets) and targets[len(samples)] < elapsed:
                samples.append(frame)
            if len(samples) == len(targets):
                break
    if len(samples) != len(targets):
        raise ValueError("The source laugh is shorter than the selected scene")
    # Keep one registration for the entire performance, including the forward bend.
    boxes = [im.getchannel("A").point(lambda a: 255 if a >= 64 else 0).getbbox() for im in samples]
    bounds = (min(b[0] for b in boxes), min(b[1] for b in boxes),
              max(b[2] for b in boxes), max(b[3] for b in boxes))
    width = round((bounds[2] - bounds[0]) * 144 / (bounds[3] - bounds[1]))
    poses = [im.crop(bounds).resize((width, 144), Image.Resampling.LANCZOS) for im in samples]
    # A strip preserves all forty indexed animation steps, including intentional holds.
    strip = Image.new("RGBA", (width * len(poses), 144))
    for i, pose in enumerate(poses):
        strip.paste(pose, (i * width, 0))
    strip.save(DEST / "laugh-strip.webp", lossless=True, method=6)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fold_plate", type=Path)
    parser.add_argument("laugh_clip", type=Path)
    args = parser.parse_args()
    DEST.mkdir(parents=True, exist_ok=True)
    crossed_arms(args.fold_plate)
    belly_laugh(args.laugh_clip)
