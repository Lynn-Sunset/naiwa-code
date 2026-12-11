"""Draw three original pixel performances. The terminal and preview share these frames."""
import base64
import gzip
import json
import math
from bisect import bisect_right
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SIZE = (128, 84)
FRAMES = 64
FRAME_MS = 125

# Shared scene inks, followed by the actor's warm skin, belly and iris colors.
INK, DEEP, PLUM, WINE, MAUVE, DUST, ROSE, SALMON, APRICOT, IVORY = range(10)
TEAL0, TEAL1, TEAL2, TEAL3, MINT, ICE, BRASS, RUST, RED, POPPY = range(10, 20)
TOAST, HONEY, WHEAT, GOLD, BUTTER, MILK, BELLY, SAND, MOSS, LIME = range(20, 30)
EYE, CREAM, INDIGO, BLUE, LILAC, COPPER = range(30, 36)
COLORS = (
    "211C29", "242434", "373043", "514055", "6D5166", "927082", "C2878A", "E6A390",
    "F7C494", "FFF1C9", "152F37", "234752", "386675", "528B92", "87B9AC", "C9E0BA",
    "BC8552", "924F45", "C65449", "F07957", "966A3D", "BE8C49", "DBA959", "EDBE64",
    "F6D47F", "FFE59C", "E8CBA0", "CCA678", "799657", "ACC778", "25392B", "F9ECD1",
    "383A56", "525D77", "89849A", "C47C65",
)


def clamp(t):
    return max(0, min(1, t))


def smooth(t):
    t = clamp(t)
    return t*t*(3 - 2*t)


def lerp(a, b, t):
    return a + (b-a)*t


def between(a, b, t):
    return tuple(lerp(x, y, t) for x, y in zip(a, b))


def pose(frame, keys):
    """Interpolate coordinates between keyframes, preserving deliberate holds."""
    i = bisect_right(keys, frame, key=lambda key: key[0])
    if i == 0:
        return keys[0][1]
    if i == len(keys):
        return keys[-1][1]
    f0, start = keys[i-1]
    f1, end = keys[i]
    return between(start, end, smooth((frame-f0)/(f1-f0)))


def dot(d, p, r, color):
    x, y = (round(v) for v in p)
    d.ellipse((x-r, y-r, x+r, y+r), fill=color)


def line(d, points, color, width=1):
    d.line([(round(x), round(y)) for x, y in points], fill=color, width=width)


def glint(d, x, y, size):
    line(d, [(x-size, y), (x+size, y)], BUTTER)
    line(d, [(x, y-size), (x, y+size)], IVORY)


class Naiwa:
    """The planted feet anchor a pear silhouette whose head and shoulders can lean."""
    def __init__(self, d, x, floor, lean=0, stretch=1, gaze=(0, 0), blink=False, mouth="smile"):
        self.d, self.x, self.floor = d, x, floor
        self.lean, self.stretch = lean, stretch
        p = self.point

        def shape(points, color, outline=None):
            d.polygon([p(x, y) for x, y in points], fill=color, outline=outline)

        shape([(-6,1),(-2,0),(3,0),(8,2),(10,5),(11,11),(13,18),(17,25),(22,32),
               (25,39),(26,47),(25,53),(22,58),(18,61),(17,65),(19,67),(18,68),
               (9,68),(7,66),(6,62),(-6,62),(-8,67),(-10,68),(-20,68),(-21,66),
               (-18,64),(-18,60),(-22,56),(-25,50),(-25,41),(-23,35),(-19,29),
               (-14,22),(-11,15),(-10,8),(-9,4)], WHEAT, TOAST)
        shape([(-8,5),(-5,2),(1,1),(6,2),(9,5),(10,12),(13,20),(18,27),(22,34),
               (23,41),(19,48),(8,54),(-9,54),(-21,51),(-24,45),(-23,37),(-19,30),
               (-13,22),(-10,15)], GOLD)
        shape([(-7,4),(-3,2),(2,2),(6,3),(8,5),(9,11),(8,14),(4,15),(-3,14),
               (-7,15),(-9,12),(-9,8)], BUTTER)
        line(d, [p(-8,6),p(-6,3),p(-2,2),p(2,2)], MILK)
        line(d, [p(-16,25),p(-12,19),p(-10,13)], BUTTER)
        line(d, [p(12,18),p(15,25),p(20,32),p(22,38)], WHEAT, 2)
        shape([(-23,40),(-20,36),(-14,33),(-7,31),(2,31),(11,33),(19,36),(22,41),
               (23,47),(21,51),(16,55),(6,57),(-5,57),(-15,55),(-21,52),(-23,47)], SAND)
        shape([(-22,40),(-19,36),(-12,33),(-5,32),(4,32),(13,34),(20,38),(21,43),
               (20,49),(14,53),(5,55),(-5,55),(-14,53),(-20,50),(-22,46)], BELLY)
        line(d, [p(-20,39),p(-16,36),p(-10,34),p(-5,33)], CREAM)
        line(d, [p(-19,65),p(-16,65),p(-14,66)], GOLD)
        line(d, [p(10,66),p(14,66),p(16,65)], HONEY)

        for side in (-1, 1):
            ex, ey = p(side*5, 8)
            if blink:
                line(d, [(ex-3,ey),(ex,ey+1),(ex+2,ey)], TOAST)
            else:
                d.ellipse((ex-3, ey-4, ex+3, ey+3), fill=MOSS)
                d.ellipse((ex-2, ey-3, ex+2, ey+2), fill=LIME)
                px, py = ex + round(gaze[0]), ey + round(gaze[1])
                d.ellipse((px-2, py-2, px+1, py+2), fill=EYE)
                d.point((px-1, py-2), fill=CREAM)
        if mouth == "oh":
            mx, my = p(1, 15)
            d.ellipse((mx-1,my-1,mx+1,my+2), fill=TOAST)
        elif mouth == "flat":
            line(d, [p(-3,15), p(4,15)], TOAST)
        else:
            line(d, [p(-4,14),p(-2,15),p(2,15),p(5,14)], TOAST)

    def point(self, x, y):
        return (round(self.x + x + self.lean*(1-y/68)), round(self.floor + (y-68)*self.stretch))

    def arm(self, side, elbow, hand):
        joints = [self.point(side*15, 28), elbow, hand]
        for color, thickness, lift in ((TOAST,9,1),(WHEAT,8,0),(GOLD,5,-1)):
            stroke = [(x,y+lift) for x,y in joints]
            line(self.d, stroke, color, thickness)
            for joint in stroke:
                dot(self.d, joint, (thickness-1)//2, color)
        dot(self.d, hand, 3, HONEY)
        dot(self.d, (hand[0],hand[1]-1), 2, BUTTER)
        line(self.d, [(hand[0]+side,hand[1]),(hand[0]+2*side,hand[1]-1)], TOAST)


def pot(d, x, y, w, h):
    d.rectangle((x-w-3,y+3,x+w+3,y+6), fill=INK)
    d.rectangle((x-w-3,y+3,x+w+3,y+4), fill=TEAL3)
    d.polygon([(x-w,y),(x+w,y),(x+w-1,y+h-2),(x+w-4,y+h),(x-w+4,y+h),
               (x-w+1,y+h-2)], fill=TEAL2, outline=INK)
    d.rectangle((x-w+3,y+3,x-w+5,y+h-3), fill=TEAL3)
    d.ellipse((x-w,y-3,x+w,y+3), fill=MINT, outline=INK)
    d.ellipse((x-w+2,y-2,x+w-2,y+1), fill=TEAL0)
    line(d, [(x-w+4,y+2),(x-2,y+2)], ICE)


def lid(d, cx, cy, angle):
    a = math.radians(angle)
    def at(x, y):
        return (round(cx + x*math.cos(a)-y*math.sin(a)), round(cy + x*math.sin(a)+y*math.cos(a)))
    d.polygon([at(x,y) for x,y in [(-16,1),(-13,-1),(-6,-4),(5,-4),(13,-1),(16,1),
                                    (13,3),(-12,3)]], fill=MINT, outline=INK)
    line(d, [at(-12,0),at(-5,-3),at(4,-3)], ICE)
    line(d, [at(-12,2),at(12,2)], TEAL2)
    line(d, [at(0,-4),at(0,-7)], INK, 2)
    line(d, [at(-2,-7),at(2,-7)], POPPY, 3)


def drums(d, f):
    d.rectangle((0,0,127,83), fill=DEEP)
    d.polygon([(4,0),(26,0),(72,68),(28,68)], fill=PLUM)
    d.polygon([(95,0),(108,0),(87,69),(57,69)], fill=PLUM)
    for x in range(5,128,16):
        d.rectangle((x,2,x+4,4), fill=BRASS)
        line(d, [(x+1,3),(x+3,3)], BUTTER)
    for x in (0, 112):
        d.rectangle((x,40,x+15,69), fill=INK, outline=WINE)
        for y,r in ((46,3),(59,6)):
            dot(d,(x+7,y),r,WINE)
            dot(d,(x+7,y),r-2,PLUM)
    d.rectangle((0,69,127,83), fill=WINE)
    for x in range(-12,140,21):
        line(d, [(x,83),(x+9,70)], PLUM)

    # One frame of contact followed by a long rebound makes the double downbeat read.
    left = pose(f, [(0,(36,30)),(3,(43,46)),(7,(35,29)),(12,(43,46)),(16,(36,29)),
                    (21,(43,46)),(24,(37,25)),(28,(39,19)),(31,(44,46)),(36,(35,32)),
                    (47,(39,34)),(53,(39,48)),(63,(39,48))])
    right = pose(f, [(0,(77,40)),(4,(78,27)),(7,(77,47)),(11,(80,27)),(15,(77,47)),
                     (19,(80,26)),(24,(76,46)),(28,(75,18)),(31,(77,47)),(36,(81,29)),
                     (43,(88,23)),(49,(97,32)),(54,(94,35)),(63,(94,35))])
    nod = 0.035*math.cos((f-3)*math.pi/4) if f<31 else -0.05*math.sin(clamp((f-31)/17)*math.pi)
    actor = Naiwa(d, 59, 77, 5*smooth((f-31)/16), 1-nod,
                  (1,-1) if f>31 else (0,1), f in (55,56), "flat" if f>=49 else "smile")
    pot(d,32,60,16,17)
    pot(d,88,60,15,13)
    if f < 31:
        lid(d,88,57,0)
    if f >= 33:
        line(d, [(84,59),(91,47)], BUTTER, 2)
    def stick(hand, side):
        lift = clamp((hand[1]-26)/20)
        end = (hand[0]+side*12, hand[1]+lerp(-15,13,lift))
        line(d, [hand,end], HONEY, 3)
        line(d, [hand,end], MILK)
        dot(d, end, 1, POPPY)
    stick(left,-1)
    if f<=32:
        stick(right,1)
    actor.arm(-1,(40,left[1]+9),left)
    actor.arm(1,(right[0]-5,right[1]+11),right)
    if f >= 31:
        if f <= 49:
            t = (f-31)/18
            cx,cy = lerp(88,97,t),lerp(57,39,t)-25*math.sin(math.pi*t)
            angle = -360*t
        else:
            cx,cy,angle = right[0],right[1]+7,0
        lid(d,cx,cy,angle)
        if 35<=f<=42:
            line(d, [(cx-13,cy+11),(cx-10,cy+15)], DUST)
        if f in (49,50):
            glint(d,110,29,2)
    for hit, x in ((3,31),(7,88),(12,31),(15,88),(21,31),(24,88),(31,31),(31,88)):
        if 0 <= f-hit < 3:
            spread = (f-hit)*2
            line(d, [(x-9-spread,55-spread),(x-13-spread,51-spread)], BUTTER)
            line(d, [(x+9+spread,54-spread),(x+11+spread,50-spread)], POPPY)


def plane_point(f):
    # Three cubic arcs carry the plane around the roof and back onto Naiwa's head.
    arcs = [(27,37,((65,37),(78,25),(105,13),(114,25))),
            (37,45,((114,25),(124,40),(95,48),(79,30))),
            (45,55,((79,30),(67,15),(49,5),(35,10)))]
    for begin,end,(a,b,c,d) in arcs:
        if f <= end or end == 55:
            t = clamp((f-begin)/(end-begin))
            ab,bc,cd = between(a,b,t),between(b,c,t),between(c,d,t)
            abbc,bccd = between(ab,bc,t),between(bc,cd,t)
            x,y = between(abbc,bccd,t)
            angle = math.atan2(bccd[1]-abbc[1],bccd[0]-abbc[0])
            return x,y,angle


def paper(d, x, y, angle, scale=1):
    c,s = math.cos(angle), math.sin(angle)
    def at(px,py):
        return (round(x+scale*(px*c-py*s)),round(y+scale*(px*s+py*c)))
    d.polygon([at(11,0),at(-10,-7),at(-6,0),at(-9,5)], fill=IVORY, outline=RUST)
    d.polygon([at(10,0),at(-6,0),at(-9,5)], fill=POPPY)
    line(d,[at(-6,0),at(9,0)],COPPER)


def roof(d, f):
    for y,end,color in ((0,12,BLUE),(13,25,LILAC),(26,39,DUST),(40,57,ROSE),(58,83,SALMON)):
        d.rectangle((0,y,127,end),fill=color)
    d.ellipse((93,22,111,40),fill=APRICOT)
    for x,y,w in ((-4,22,13),(65,9,14),(91,16,6)):
        line(d,[(x,y),(x+w,y)],BELLY)
        line(d,[(x+3,y-1),(x+w-4,y-1)],BELLY)
    for x,w,h in ((0,14,16),(16,8,21),(27,14,10),(68,15,9),(83,11,19),(96,17,15),(115,14,24)):
        d.rectangle((x,68-h,x+w,68),fill=MAUVE)
        if w>9:
            d.rectangle((x+3,71-h,x+5,73-h), fill=ROSE)
    line(d,[(122,45),(122,30),(116,28)],PLUM)
    line(d,[(115,32),(126,27)],PLUM)
    d.rectangle((0,66,127,83),fill=PLUM)
    d.rectangle((0,65,127,67),fill=COPPER)
    line(d,[(0,69),(127,69)],INK)
    for x in range(-16,128,28):
        line(d,[(x,80),(x+19,80)],WINE)
    if 30 < f < 53:
        for delay in (3,6,9):
            if f-delay >= 27:
                x,y,_ = plane_point(f-delay)
                x2,y2,_ = plane_point(f-delay-1)
                line(d,[(x,y),(x2,y2)],IVORY)
    left = pose(f,[(0,(36,43)),(6,(44,42)),(12,(46,46)),(17,(49,45)),(22,(33,46)),
                   (27,(31,50)),(35,(27,54)),(49,(25,48)),(55,(23,45)),(61,(25,51))])
    right = pose(f,[(0,(62,44)),(6,(52,42)),(12,(57,47)),(17,(52,45)),(23,(36,42)),
                    (27,(64,37)),(30,(66,36)),(35,(61,42)),(46,(54,50)),(54,(56,44)),(61,(52,49))])
    lean,_ = pose(f,[(0,(3,0)),(16,(4,0)),(23,(-7,0)),(28,(9,0)),(34,(4,0)),
                     (48,(1,0)),(54,(-3,0)),(63,(-3,0))])
    gaze = (1,1) if f<25 else (1,-1) if f<52 else (0,-1)
    mouth = "flat" if f>=55 else "oh" if f>36 else "smile"
    actor = Naiwa(d,38,78,lean,0.98 if f<25 else 1, gaze, f in (20,21,54), mouth)
    actor.arm(-1,(left[0]-10,left[1]+10),left)
    actor.arm(1,(right[0]+4,right[1]+9),right)
    if f < 16:
        fold = smooth(f/15)
        x,y = 49,43
        top = round(lerp(-10,-3,fold))
        d.polygon([(x-13,y+top),(x+11,y-6),(x+14,y+6),(x-10,y+8)],fill=CREAM,outline=RUST)
        d.polygon([(x-13,y+top),(x+round(lerp(-12,10,fold)),y+2),(x-10,y+8)],fill=POPPY)
        line(d,[(x-9,y+6),(x+10,y-5)],COPPER)
    elif f < 27:
        paper(d,right[0]+4,right[1]-2,-0.17)
    else:
        x,y,a = plane_point(f)
        if f>55:
            y += min(2,f-55)
            a += 0.28*smooth((f-55)/4)
        paper(d,x,y,a,1+0.3*smooth((f-49)/8))
        if f in (55,56):
            glint(d,22,7,2)


def puppet(d, x, y, formed, wink, wave, bow):
    angle = math.radians(25)*bow
    c,s = math.cos(angle),math.sin(angle)
    def points(coords):
        result = []
        for px,py in coords:
            dx = (px+5)*lerp(0.7,1,formed)
            dy = (py-6)*lerp(0.22,1,formed)
            result.append((round(x-5+c*dx-s*dy),round(y+6+s*dx+c*dy)))
        return result
    d.polygon(points([(-9,-2),(-11,-10),(-10-2*formed,-22),(-8-2*formed,-23),
                      (-4,-16),(-2,-7),(1,-7),(4+wave,-20),(7+wave,-21),
                      (8+wave,-17),(5,-5),(11,-3),(14,0),(12,3),(6,4),
                      (5,9),(-2,12),(-9,9),(-12,4)]), fill=PLUM)
    if formed < 0.65:
        return
    if wink:
        line(d, points([(5,-1),(7,0),(9,-1)]), APRICOT)
    else:
        dot(d, points([(7,-1)])[0], 1, IVORY)
    line(d,points([(11,1),(14,0)]),WINE)


def shadow(d, f):
    d.rectangle((0,0,127,83),fill=DEEP)
    d.polygon([(49,6),(122,6),(120,67),(49,67)],fill=PLUM)
    d.rectangle((49,8,119,64),fill=BRASS)
    d.rectangle((51,10,117,62),fill=APRICOT)
    d.polygon([(5,61),(117,10),(117,60),(7,67)],fill=BELLY)
    d.polygon([(0,0),(37,0),(27,8),(18,11),(12,19),(8,39),(0,51)],fill=WINE)
    for x in (3,10,18):
        line(d,[(x,1),(x+2,5),(x-3,13)],MAUVE,2)
    d.polygon([(122,0),(127,0),(127,65),(123,57),(121,36),(117,16),(111,9)],fill=WINE)
    d.rectangle((0,68,127,83),fill=PLUM)
    line(d,[(0,68),(127,68)],COPPER)
    # Withdraw the wrist to detach the silhouette. It then takes its own bow.
    rise = smooth((f-3)/17)
    free = smooth((f-36)/11)
    bow = math.sin(math.pi*clamp((f-48)/11))
    x = 66 + round(rise*24) + round(free*6)
    y = 52 - round(rise*12)
    if f < 47:
        root = round(lerp(49,x-6,free))
        d.polygon([(root,62),(root,58),(x-9,y),(x-4,y+6),(root+4,62)],fill=PLUM)
    if free>0:
        foot = y+8+round(11*free)
        d.ellipse((x-13,y+4,x+3,foot-1),fill=PLUM)
        d.ellipse((x-12,foot-4,x+6,foot),fill=PLUM)
        dot(d,(x-14,y+8+free*2),round(3*free),PLUM)
    ear = math.sin(f*0.7)*2 if 18<f<36 else 0
    puppet(d,x,y,smooth((f-7)/12), f in (46,47,57,58), ear-5*bow, bow)
    if f in (58,59,60):
        line(d,[(x+13,y-12),(x+17,y-14)],COPPER)
    in_hand = pose(f,[(0,(29,50)),(7,(31,45)),(18,(45,35)),(33,(45,35)),(41,(37,45)),
                      (47,(22,54)),(57,(20,53)),(63,(20,53))])
    out_hand = pose(f,[(0,(49,48)),(5,(46,44)),(18,(53,30)),(33,(53,30)),(41,(51,43)),
                       (47,(46,52)),(56,(47,49)),(63,(47,49))])
    actor = Naiwa(d,32,78,lerp(4,-5,free),0.96+free*0.04,(1,0 if f<46 else -1),
                  f in (33,34,49), "oh" if f>=47 else "smile")
    actor.arm(-1,(in_hand[0]-10,in_hand[1]+10),in_hand)
    actor.arm(1,(out_hand[0]-1,out_hand[1]+11),out_hand)
    if 8 <= f < 42:
        hx,hy = out_hand
        lift = rise*(1-free)
        for dx,height in ((-1,7),(3,6)):
            line(d,[(hx+dx,hy),(hx+dx+dx*lift,hy-height*lift)],HONEY,3)
            dot(d,(hx+dx+dx*lift,hy-height*lift),1,TOAST)
    line(d,[(4,76),(12,76),(6,74),(6,64),(9,58)],TEAL3,2)
    d.polygon([(3,59),(7,54),(13,52),(16,59),(10,62)],fill=TEAL2,outline=INK)
    line(d,[(13,53),(16,59)],IVORY,2)


PROGRAM = [
    ("pot-encore", "锅盖返场", drums, [(0,"筷子点拍"),(25,"敲飞锅盖"),(49,"单手消音")]),
    ("return-mail", "纸飞机回信", roof, [(0,"折起机翼"),(25,"甩腕放飞"),(55,"请戴好帽子")]),
    ("runaway-shadow", "影子抢戏", shadow, [(0,"借一束光"),(18,"捏只兔子"),(42,"影子自己谢幕")]),
]


def main():
    palette = bytes.fromhex("".join(COLORS))
    def surface(size):
        im = Image.new("P", size)
        im.putpalette(palette)
        return im

    strips = []
    for name, title, paint, shots in PROGRAM:
        frames = []
        for f in range(FRAMES):
            im = surface(SIZE)
            paint(ImageDraw.Draw(im), f)
            frames.append(im)
        reel = dict(title=title, width=SIZE[0], height=SIZE[1], frameMs=FRAME_MS, palette=COLORS,
                    shots=[dict(start=n, caption=caption) for n,caption in shots],
                    pixels=base64.b64encode(b"".join(im.tobytes() for im in frames)).decode("ascii"))
        raw = json.dumps(reel, ensure_ascii=False, separators=(",",":")).encode()
        (ROOT / "assets" / (name+".json.gz")).write_bytes(gzip.compress(raw, mtime=0))
        strips.append(frames)

    # Each panel previews the corresponding terminal reel at its actual playback speed.
    preview = []
    for poses in zip(*strips):
        w,h = SIZE
        strip = surface((3*w+6,h))
        for i,im in enumerate(poses):
            strip.paste(im,(i*(w+3),0))
        preview.append(strip.resize((strip.width*2,strip.height*2),Image.Resampling.NEAREST))
    preview[0].save(ROOT / "docs" / "after-hours.gif", save_all=True, append_images=preview[1:],
                    duration=[120,130]*(FRAMES//2), loop=0, optimize=False, disposal=1)


if __name__ == "__main__":
    main()
