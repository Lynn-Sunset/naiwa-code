"""Composite the original Naiwa performances into the pixel short for the TUI and GIF."""
import base64
import gzip
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[1]
W, H = 96, 64
CAST_SCALE = 2
FRAME_MS = 125
SCENES = ("星落池塘", "单车过桥", "荷叶起跳", "点亮星座")
SHOT = 40

# One indexed palette keeps cuts, the terminal's limited colors and the GIF consistent.
COLORS = (
    "000000", "172735", "21384B", "314C5A", "536D6D", "314E50", "24413F",
    "172F33", "386367", "447B77", "75A194", "A6C3A6", "28302F", "966937",
    "D79B4C", "F0BE62", "FFE6A1", "98B969", "FFF3C5", "B65B46", "EF9370",
    "705746", "AE8260", "456B4F", "78A368", "E8A0A0", "6EAAA0", "FFDB70",
)
(CLEAR, NIGHT, SKY, MIST, CLOUD, HILL, TREES, NEAR, WATER, WAVE, GLINT, SILVER,
 INK, UMBER, OCHRE, GOLD, CREAM, IRIS, PEARL, RED, CORAL, WOOD, PLANK, LEAF,
 SAGE, BLOOM, FOAM, STAR) = ("#" + color for color in COLORS)


def mix(a, b, t):
    return round(a + (b - a) * t)


def ease(t):
    t = max(0, min(1, t))
    return t * t * (3 - 2 * t)


def streak(d, x, y, length, color):
    d.line((x, y, x + length - 1, y), fill=color)


def sparkle(d, x, y, size=1):
    d.line((x, y - size, x, y + size), fill=CREAM)
    d.line((x - size, y, x + size, y), fill=CREAM)
    d.point((x, y), fill=PEARL)


def star(d, x, y):
    # Five blunt points, a lit upper edge and a darker lower facet.
    d.polygon([(x, y-5), (x+2, y-2), (x+5, y-2), (x+3, y+1),
               (x+3, y+4), (x, y+3), (x-3, y+5), (x-3, y+1), (x-5, y-1), (x-2, y-2)], fill=UMBER)
    d.polygon([(x, y-4), (x+1, y-1), (x+4, y-1), (x+2, y+1),
               (x+2, y+3), (x, y+2), (x-2, y+3), (x-2, y), (x-4, y-1), (x-1, y-1)], fill=STAR)
    d.line((x, y-3, x-1, y), fill=PEARL)
    d.point((x-2, y), fill=CREAM)


def landscape(d, frame, *, horizon=37, pan=0, moon=(15, 12)):
    d.rectangle((0, 0, W-1, H-1), fill=NIGHT)
    d.rectangle((0, horizon//3, W-1, H-1), fill=SKY)
    d.rectangle((0, horizon*2//3, W-1, H-1), fill=MIST)
    stars = [(5, 8), (25, 4), (34, 11), (46, 6), (59, 13), (73, 4), (86, 10),
             (94, 3), (10, 18), (42, 19), (81, 17)]
    for i, (sx, sy) in enumerate(stars):
        x = (sx - pan//6) % W
        if (frame + i*8) % 49 in (2, 3, 4) and sy < 14:
            sparkle(d, x, sy)
        else:
            d.point((x, sy), fill=SILVER if i % 3 else GLINT)
    mx, my = moon
    for dy in range(-6, 7):
        for dx in range(-6, 7):
            if dx*dx + dy*dy <= 38 and (dx-3)**2 + (dy+2)**2 > 29:
                d.point((mx+dx,my+dy), fill=CREAM)
    d.line((mx-3, my+4, mx, my+5), fill=PEARL)
    for x, y, length in [(7, horizon-12, 8), (44, horizon-15, 6), (80, horizon-10, 11)]:
        x = (x - pan//4 + 12) % (W+14) - 12
        streak(d, x, y, length, CLOUD)
        streak(d, x+2, y-1, max(2, length//2), CLOUD)
    # Two layers of island silhouettes drift at different speeds in the bridge shot.
    for start in range(-48, W+48, 48):
        x = start - pan//3 % 48
        d.polygon([(x,horizon), (x+6,horizon-4), (x+11,horizon-4), (x+17,horizon-9),
                   (x+24,horizon-12), (x+31,horizon-7), (x+37,horizon-8),
                   (x+48,horizon-2), (x+48,horizon+2)], fill=HILL)
    for start in range(-36, W+36, 36):
        x = start - pan//2 % 36
        d.polygon([(x,horizon+1), (x+5,horizon-2), (x+9,horizon-2), (x+12,horizon-5),
                   (x+15,horizon-5), (x+18,horizon-3), (x+25,horizon-4),
                   (x+31,horizon), (x+36,horizon), (x+36,horizon+2)], fill=TREES)
    d.rectangle((0,horizon+1,W-1,H-1), fill=WATER)
    streak(d, 0, horizon+1, W, WAVE)
    for i in range(16):
        y = horizon + 3 + (i*7) % max(1, H-horizon-3)
        x = (i*29 + frame//(4+i%3) - pan + 8) % (W+13) - 8
        streak(d, x, y, 2+i%6, WAVE)
    for i in range(5):
        y = horizon+3+i*3
        x = mx + round(2*math.sin(frame/5+i)) - i//2
        streak(d, x, y, 2+i, GLINT)


def reeds(d, x, y, swing=0):
    d.line((x,y,x-2,y-9), fill=NEAR)
    d.line((x+2,y,x+4+swing,y-15), fill=NEAR)
    d.rectangle((x+3+swing,y-16,x+4+swing,y-12), fill=WOOD)
    d.line((x+2,y,x+7,y-7), fill=LEAF)
    d.line((x-1,y,x-6,y-5), fill=LEAF)


def willow(d, frame):
    d.polygon([(0,0),(17,0),(11,2),(6,3),(0,7)], fill=NEAR)
    for x, length in ((1,16),(5,12),(9,8),(13,5)):
        sway = (frame//6 + x) % 3 - 1
        d.line([(x,0),(x,4),(x+sway,length)], fill=TREES)
        for y in range(4, length, 3):
            d.line((x+sway,y,x+sway-2,y+2), fill=LEAF)


def lily(d, x, y, r, flower=False):
    v = max(2, r//3)
    d.ellipse((x-r,y-v+2,x+r,y+v+2), fill=TREES)
    d.ellipse((x-r,y-v,x+r,y+v), fill=LEAF)
    d.arc((x-r,y-v,x+r,y+v), 184, 330, fill=SAGE)
    d.polygon([(x+2,y),(x+r+1,y+1),(x+r-1,y+v+1)], fill=WATER)
    streak(d, x-r//2, y, max(2,r//3), SAGE)
    if flower:
        d.polygon([(x-4,y-4),(x-2,y-3),(x,y-7),(x+2,y-3),(x+4,y-4),
                   (x+2,y-1),(x-2,y-1)], fill=BLOOM)
        d.point((x,y-3), fill=PEARL)


def load_cast():
    assets = ROOT / "assets"
    portraits = json.loads((assets / "portraits.json").read_text(encoding="utf-8"))
    cast = {}
    for name, key in (("stand", "idle"), ("hop", "thinking"), ("ride", "tool")):
        pose = portraits[key]
        cast[name] = []
        for frame in pose["frames"]:
            size = (pose["width"], pose["height"])
            sprite = Image.frombytes("P", size, base64.b64decode(frame["pixels"]))
            colors = bytes.fromhex("".join(color[1:] for color in frame["palette"]))
            sprite.putpalette(bytes(3) + colors)
            sprite.info["transparency"] = 0
            # The original full-body sequences face left. Here the star travels right.
            cast[name].append(ImageOps.mirror(sprite.convert("RGBA")))
    with Image.open(assets / "film-cast" / "fold.png") as plate:
        cast["fold"] = plate.convert("RGBA")
    with Image.open(assets / "film-cast" / "laugh-strip.webp") as strip:
        width, extra = divmod(strip.width, SHOT)
        if extra:
            raise ValueError("The laugh strip must contain one sample per frame of the final scene")
        cast["laugh"] = [strip.crop((i * width, 0, (i + 1) * width, strip.height)).convert("RGBA")
                         for i in range(SHOT)]
    return cast


class FilmFrame:
    def __init__(self):
        self.image = Image.new("RGB", (W * CAST_SCALE, H * CAST_SCALE))
        self.layer = Image.new("RGBA", (W, H))
        self.draw = ImageDraw.Draw(self.layer)

    def paint_layer(self):
        # Scenic pixels stay chunky. The face gets a finer grid for the green eye
        # rings, thin mouth and teeth that distinguish these two original poses.
        layer = self.layer.resize(self.image.size, Image.Resampling.NEAREST)
        self.image.paste(layer, (0, 0), layer.getchannel("A"))
        self.layer.paste((0, 0, 0, 0), (0, 0, W, H))

    def actor(self, source, cx, bottom, height):
        self.paint_layer()
        pixels = height * CAST_SCALE
        width = round(source.width * pixels / source.height)
        sprite = source.resize((width, pixels), Image.Resampling.LANCZOS)
        xy = (cx * CAST_SCALE - width // 2, (bottom + 1) * CAST_SCALE - pixels)
        self.image.paste(sprite, xy, sprite.getchannel("A"))


def fallen_star(canvas, f, cast):
    d = canvas.draw
    landscape(d, f, moon=(65,11))
    willow(d, f)
    d.polygon([(0,40),(14,43),(31,44),(46,48),(61,50),(67,55),(57,59),
               (32,61),(13,59),(0,61)], fill=NEAR)
    d.line([(0,40),(14,43),(31,44),(46,48),(60,50)], fill=SAGE)
    lily(d, 78, 53, 8, True)
    reeds(d, 5, 51, f//8%2)
    reeds(d, 92, 65)
    if f < 20:
        # The original fold plate ends at the thighs. Let its lower edge exit the shot.
        canvas.actor(cast["fold"], 27, 81, 79)
    else:
        progress = ease((f - 20) / 16)
        cx = mix(28, 46, progress)
        stride = min(len(cast["hop"]) - 1, (f - 20) // 3)
        pose = cast["hop"][stride] if f < 35 else cast["stand"][0]
        canvas.actor(pose, cx, 53, 38)
    t = ease((f-2)/18)
    sx, sy = mix(85,55,t), mix(6,47,t)
    if 3 < f < 21:
        d.line((sx+8,sy-10,sx,sy-2), fill=GLINT)
        d.line((sx+4,sy-6,sx,sy-1), fill=CREAM)
    if 20 < f < 29:
        sy -= round(5*math.sin(math.pi*(f-20)/9))
        radius = f-20
        d.arc((55-radius,47-radius//3,55+radius,48+radius//3), 8, 172, fill=FOAM)
    sy -= mix(0, 6, ease((f-32)/7))
    star(d, sx, sy)


def bicycle(canvas, f, cast):
    d = canvas.draw
    pan = f*2
    landscape(d, f, horizon=36, pan=pan, moon=(71-f//15,11))
    # The rail and the near planks move faster than the islands across the pond.
    for x in range(-12-pan%20, W+20, 20):
        d.rectangle((x,38,x+2,53), fill=WOOD)
        d.point((x,38), fill=PLANK)
    streak(d, 0, 39, W, PLANK)
    for x in range(16-pan, W+65, 64):
        d.line([(x,52),(x,24),(x+6,24),(x+6,27)], fill=WOOD)
        d.rectangle((x+4,28,x+8,33), fill=RED)
        d.rectangle((x+5,28,x+7,32), fill=GOLD)
        streak(d, x+4, 27, 5, WOOD)
        d.line((x+6,34,x+6,35), fill=CORAL)
    d.rectangle((0,53,W-1,57), fill=WOOD)
    streak(d, 0, 53, W, PLANK)
    streak(d, 0, 57, W, INK)
    for x in range(-pan%12, W+12, 12):
        d.line((x,53,x-2,55), fill=INK)
    for x in range(-pan%32-8,W+32,32):
        d.polygon([(x,58),(x+8,58),(x+1,63),(x,63)], fill=NEAR)
    cx = mix(28, 63, ease(f / (SHOT - 1)))
    ride = cast["ride"]
    # Rider, pedals and wheels are one original performance.
    canvas.actor(ride[(f * FRAME_MS // 150) % len(ride)], cx, 53, 47)
    star(d, cx + 15, 30 - f // 3 % 2)
    d.polygon([(cx+10,32),(cx+21,32),(cx+19,36),(cx+12,36)], fill=UMBER)
    streak(d, cx+10, 32, 12, CREAM)


def leap(canvas, f, cast):
    d = canvas.draw
    landscape(d, f, horizon=36, moon=(14,11))
    lily(d, 7, 61, 10, True)
    lily(d, 82, 44, 8)
    lily(d, 63, 55, 16)
    dip = round(2*math.sin(math.pi*min(1,f/14))) if f < 14 else 0
    lily(d, 24, 51+dip, 14)
    if 13 <= f <= 28:
        radius = 5 + f-13
        d.arc((24-radius,53-radius//4,24+radius,54+radius//4), 5, 175, fill=FOAM)
        for dx,dy in [(-8,-5),(6,-7),(-3,-8)]:
            t = (f-13)/15
            d.point((24+round(dx*t*2),52+round(dy*math.sin(t*math.pi))), fill=CREAM)
    t = max(0, min(1,(f-12)/23))
    arc = math.sin(math.pi*t)
    cx, foot = mix(24,62,t), mix(50,54,t)-round(18*arc)+dip
    hop = cast["hop"]
    pose = hop[min(len(hop) - 1, int(t * len(hop)))] if 0 < t < 1 else cast["stand"][0]
    canvas.actor(pose, cx, foot, 34)
    release = ease((f-23)/14)
    sx, sy = mix(cx+11,76,release), mix(foot-15,7,release)
    if release > 0:
        for i in (1,2,3):
            d.point((sx-i*2,sy+i*2), fill=CREAM if i==1 else GLINT)
    star(d,sx,sy)


def constellation(canvas, f, cast):
    d = canvas.draw
    landscape(d, f, horizon=46, moon=(89,9))
    willow(d, f)
    lily(d, 27, 60, 16)
    lily(d, 81, 56, 9, True)
    # Let the viewer see the hands on the belly and the actual change of expression.
    zoom = ease((f - 7) / 11)
    canvas.actor(cast["laugh"][f], mix(25, 23, zoom), mix(59, 79, zoom), mix(41, 77, zoom))
    points = [(50,31),(53,24),(57,19),(59,11),(63,7),(68,7),(72,12),(74,19),
              (79,24),(83,32),(81,36),(73,39),(60,39),(53,36),(50,31)]
    end = ease((f-6)/21) * (len(points)-1)
    for i,(p,q) in enumerate(zip(points,points[1:])):
        if i >= end:
            break
        t = min(1,end-i)
        d.line((p,(mix(p[0],q[0],t),mix(p[1],q[1],t))), fill=GLINT)
    for i,(x,y) in enumerate(points[:-1]):
        if i <= end:
            sparkle(d,x,y)
        else:
            d.point((x,y), fill=CLOUD)
    progress = ease(f/12)
    sx, sy = mix(38, 50, progress), mix(37, 31, progress)
    star(d,sx,sy)
    if f > 27:
        sparkle(d, 68, 7, 2 if f in (31,32,33) else 1)
        d.point((62,14), fill=SILVER)
        d.point((69,14), fill=SILVER)
    reeds(d, 3, 65, f//9%2)


def index_film(frames):
    # Pick additional colors from the photographed skin, eyes and mouth. Keep the
    # scenery colors exact and use one palette across all cuts to prevent flicker.
    w, h = frames[0].size
    strip = Image.new("RGB", (w, h * len(frames)))
    for i, frame in enumerate(frames):
        strip.paste(frame, (0, i * h))
    sample = strip.quantize(colors=216, dither=Image.Dither.NONE).getpalette()
    sampled = [bytes(sample[i:i + 3]).hex().upper() for i in range(0, len(sample), 3)]
    colors = list(dict.fromkeys((*COLORS, *sampled)))
    table = Image.new("P", (1, 1))
    table.putpalette(bytes.fromhex("".join(colors)) + bytes((256 - len(colors)) * 3))
    return [im.quantize(palette=table, dither=Image.Dither.NONE) for im in frames], colors


def main():
    cast = load_cast()
    frames = []
    for shot in (fallen_star, bicycle, leap, constellation):
        for frame in range(SHOT):
            canvas = FilmFrame()
            shot(canvas, frame, cast)
            canvas.paint_layer()
            frames.append(canvas.image)
    frames, colors = index_film(frames)
    w, h = frames[0].size
    reel = dict(title="送星回家", width=w, height=h, frameMs=FRAME_MS, palette=colors,
                shots=[dict(start=i*SHOT, caption=caption) for i,caption in enumerate(SCENES)],
                pixels=base64.b64encode(b"".join(im.tobytes() for im in frames)).decode("ascii"))
    raw = json.dumps(reel, ensure_ascii=False, separators=(",",":")).encode("utf-8")
    (ROOT / "assets" / "star-delivery.json.gz").write_bytes(gzip.compress(raw, mtime=0))
    preview = [im.resize((W*4,H*4), Image.Resampling.NEAREST) for im in frames]
    preview[0].save(ROOT / "docs" / "star-delivery.gif", save_all=True, append_images=preview[1:],
                    duration=[120,130]*(len(preview)//2), loop=0, optimize=False, disposal=1)


if __name__ == "__main__":
    main()
