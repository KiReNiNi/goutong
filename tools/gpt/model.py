"""GPT's model (白紫龙娘) from the four pictures in ref/ (front, both sides, back).

Everything is made of whole, turned boxes (no little voxels). Body, arms, legs: boxes that follow the picture and take
their colours from it. Hair: locks of tapering joints. Skirt: rows of big pointed scales (thin plates, the point cut out
in the texture) over torn cloth. Tail: a chain of bones, so it can swing like a whip.

Model space: Bedrock geometry pixels, front = -z, character's right = -x, feet at y = 0.
"""
import math, os
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd

D = os.path.dirname(os.path.abspath(__file__))
FLOOR, HAIRTOP = 1425, 105            # rows in the front picture
S = 30.0 / (FLOOR - HAIRTOP)          # model px per picture px
VOX = 0.25
CX = 478                              # front-picture column of x = 0
GLOW_ALPHA = 190
IMG = {k: np.array(Image.open(os.path.join(D, 'ref', k + '.png')).convert('RGB')).astype(np.float32) for k in ('front', 'sideR', 'sideL', 'back')}
FG = {}
for k, a in IMG.items():
    m = a.max(-1) > 92
    FG[k] = nd.binary_opening(m, iterations=1)
# front row -> row in the other pictures (landmarks: hair top, eye, arm ring, belt, knee, ankle ring, sole)
LM = {'front': [105, 255, 495, 617, 1015, 1298, 1425], 'sideR': [128, 268, 515, 650, 1046, 1333, 1460],
      'sideL': [125, 265, 505, 638, 1026, 1312, 1440], 'back': [108, 255, 490, 606, 1015, 1298, 1415]}
def vrow(view, r): return float(np.interp(r, LM['front'], LM[view])) if LM['front'][0] <= r <= LM['front'][-1] else r + (LM[view][0] - 105 if r < 105 else LM[view][-1] - 1425)
def vcol(view, u):  # u = model x (front/back) or z (sides) in picture px
    return {'front': CX + u, 'back': 515 - u, 'sideR': 605 - u, 'sideL': 419 + u}[view]

def tab(pts):
    a = np.array(pts, float)
    return lambda r, i=1: float(np.interp(r, a[:, 0], a[:, i]))

def poly(pts):
    im = Image.new('1', (1024, 1536)); ImageDraw.Draw(im).polygon([tuple(p) for p in pts], fill=1); return np.array(im)
def rect(x0, y0, x1, y1): return poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
def flip(m, axis2):  # mirror a mask about column axis2/2
    o = np.zeros_like(m); c = np.arange(1024); s = axis2 - c; ok = (s >= 0) & (s < 1024); o[:, c[ok]] = m[:, s[ok]]; return o

# ---- same skin / hair tone in all pictures (GPT drew the sides pinker)
def _skin(a): return (a[..., 0] > a[..., 2] + 6) & (a[..., 1] > 140) & (a[..., 0] > 200)
_ref = IMG['front'][_skin(IMG['front'])].mean(0)
for k in ('sideR', 'sideL', 'back'):
    m = _skin(IMG[k]); w = nd.gaussian_filter(m.astype(np.float32), 1.2)[..., None]
    lum = IMG[k].mean(-1, keepdims=True) / IMG[k][m].mean()
    IMG[k] = np.clip(IMG[k] * (1 - w) + _ref * lum * w, 0, 255)

# ---- the eyes: a thin white line right above the eye, the purple-grey line outside it stays
def eyeliner():
    im = Image.fromarray(IMG['front'].astype(np.uint8)); k = 4
    big = im.crop((370, 230, 580, 280)).resize((210 * k, 50 * k), Image.LANCZOS); d = ImageDraw.Draw(big)
    for pts in ([(397, 246), (412, 245.5), (432, 246.5), (447, 252), (453, 258.5)], [(550, 246), (536, 245.5), (516, 246.5), (501, 252), (491, 258.5)]):
        d.line([((x - 370) * k, (y - 230) * k) for x, y in pts], fill=(255, 252, 255), width=int(3.4 * k), joint='curve')
    im.paste(big.resize((210, 50), Image.LANCZOS), (370, 230)); IMG['front'][:] = np.array(im)
# eyeliner()   (the final picture already has the thin pale line)

# ---- where each part is in the front picture
FACE = [(470, 183), (500, 183), (510, 200), (540, 225), (548, 240), (547, 280), (530, 305), (505, 325), (475, 333), (445, 325), (418, 308),
        (397, 282), (394, 248), (410, 215), (433, 195), (440, 220), (452, 245), (478, 268), (470, 240), (463, 214), (471, 213)]
ARM = [(400, 375), (362, 380), (343, 400), (338, 432), (322, 440), (316, 490), (335, 502), (330, 588), (300, 592), (284, 742), (278, 800), (300, 845),
       (318, 864), (326, 835), (318, 805), (334, 790), (332, 742), (346, 700), (367, 598), (388, 510), (393, 496), (392, 432)]
LEGF = [(400, 690), (393, 745), (374, 800), (374, 890), (390, 985), (385, 1000), (388, 1045), (394, 1060), (394, 1150), (410, 1250), (408, 1300), (411, 1340),
        (399, 1362), (397, 1425), (473, 1425), (472, 1362), (462, 1340), (466, 1300), (461, 1250), (469, 1150), (471, 1060), (476, 1045), (477, 1000), (477, 690)]
TORSO = [(447, 330), (505, 330), (507, 342), (520, 372), (545, 378), (566, 384), (566, 428), (573, 445), (570, 478), (548, 500), (538, 555), (545, 585), (556, 600),
         (556, 640), (400, 640), (400, 600), (411, 585), (418, 555), (408, 500), (386, 478), (383, 445), (390, 428), (390, 384), (411, 378), (436, 372), (445, 342)]
LOCK = [(250, 386, 36), (280, 387, 36), (300, 392, 36), (320, 402, 35), (340, 415, 33), (360, 417, 30), (380, 410, 30), (400, 393, 28), (420, 383, 22), (438, 385, 12)]
lockc, = (tab(LOCK),)
LOCKP = [(c - w / 2, r) for r, c, w in LOCK] + [(c + w / 2, r) for r, c, w in LOCK[::-1]]
PF = {'face': poly(FACE), 'armR': poly(ARM), 'legR': poly(LEGF), 'torso': poly(TORSO), 'lockR': poly(LOCKP)}
PF['armL'] = flip(PF['armR'], 956); PF['legL'] = flip(PF['legR'], 962); PF['lockL'] = flip(PF['lockR'], 948)
HORNF = poly([(484, 98), (520, 112), (530, 128), (556, 138), (572, 160), (620, 170), (780, 100), (780, 0), (484, 0)]) | poly([(420, 100), (420, 0), (500, 0), (500, 100), (474, 117), (462, 117), (440, 100)])

# ---- the area of a picture each part may take colours from
V = {}
def area(part, view, m): V[(part, view)] = m & nd.binary_erosion(FG[view], iterations=6 if part == 'arm' and view[0] == 's' else 2)
hairF = rect(300, 100, 640, 336) & ~nd.binary_dilation(PF['face'], iterations=2) & ~HORNF
hairF &= ~rect(440, 325, 512, 345) & ~poly([(400, 285), (545, 285), (520, 345), (430, 345)])
area('cap', 'front', hairF)
area('face', 'front', nd.binary_erosion(PF['face'], iterations=4)); area('lock', 'front', PF['lockR'] | PF['lockL'])
others = PF['armR'] | PF['armL'] | PF['torso'] | PF['lockR'] | PF['lockL'] | PF['face']
area('hairBack', 'front', rect(270, 262, 690, 600) & ~nd.binary_dilation(others, iterations=5) & ~rect(395, 262, 555, 640) & ~rect(300, 585, 660, 640) & ((IMG['front'][..., 1] < 150) | rect(0, 0, 1024, 350)))
area('torso', 'front', PF['torso'] & ~nd.binary_dilation(PF['lockR'] | PF['lockL'], iterations=3)); area('arm', 'front', PF['armR'] | PF['armL'])
area('leg', 'front', (PF['legR'] | PF['legL']) & rect(0, 762, 1024, 1536) & ~poly([(380, 755), (440, 755), (400, 790), (372, 850)]) & ~((nd.binary_dilation(poly([(374, 855), (374, 890), (390, 985), (384, 1000), (300, 1000), (300, 855)]), iterations=9) | flip(nd.binary_dilation(poly([(374, 855), (374, 890), (390, 985), (384, 1000), (300, 1000), (300, 855)]), iterations=9), 962)) & nd.binary_dilation(IMG['front'][..., 1] < 170, iterations=3)))
skF = rect(255, 598, 702, 985) & ~nd.binary_dilation(PF['armR'] | PF['armL'], iterations=3) & ~((PF['legR'] | PF['legL']) & rect(0, 745, 1024, 1536)) & ~rect(462, 650, 500, 760)
_a = IMG['front']; purpleF = (_a[..., 1] < 118)
area('skirt', 'front', skF & ~nd.binary_dilation(nd.binary_opening(purpleF, iterations=5), iterations=3))
clothF = rect(252, 845, 377, 1215) & nd.binary_dilation(nd.binary_opening(purpleF & FG['front'], iterations=4), iterations=6)
clothF = nd.binary_closing(clothF, iterations=9) & rect(252, 845, 377, 1215); CLOTHS = None
area('cloth', 'front', clothF)
area('tassel', 'front', rect(463, 655, 498, 752))
for v, sgn in (('sideR', 1), ('sideL', -1)):
    # polygons written for sideR as z values, turned into columns
    zz = lambda pts: poly([(vcol(v, z), vrow(v, r)) for z, r in pts])
    face = zz([(20, 238), (-35, 182), (-55, 190), (-50, 250), (-60, 280), (-52, 325), (-30, 335), (0, 325), (22, 285)])
    hair = zz([(-85, 100), (-85, 240), (-55, 250), (-58, 200), (-45, 178), (25, 240), (22, 262), (60, 262), (60, 330), (250, 330), (250, 190), (125, 185), (60, 172), (38, 135), (22, 105), (-30, 105)])
    area('face', v, face); area('cap', v, hair)
    area('hairBack', v, zz([(75, 262), (240, 262), (240, 655), (150, 655), (95, 590), (92, 360)]))
    area('lock', v, zz([(50, 250), (24, 250), (20, 320), (-8, 400), (-10, 420), (2, 415), (12, 370), (45, 300)]))
    area('arm', v, zz([(80, 362), (15, 362), (10, 440), (4, 500), (18, 520), (18, 590), (16, 730), (0, 745), (-3, 800), (30, 838), (55, 800), (60, 730), (72, 590), (80, 505), (100, 490), (88, 430)]))
    area('torso', v, zz([(8, 412), (-95, 412), (-95, 500), (-60, 505), (-60, 590), (-68, 625), (10, 612), (12, 520)]))
    area('skirt', v, zz([(-88, 605), (-88, 728), (-20, 728), (-8, 800), (0, 742), (5, 625)]) | zz([(65, 640), (130, 610), (200, 720), (218, 850), (205, 960), (170, 950), (105, 905), (70, 850)]))
    area('leg', v, zz([(-8, 770), (-90, 770), (-90, 990), (-60, 1000), (-90, 1100), (-90, 1430), (60, 1430), (62, 1004), (28, 988), (26, 880), (8, 860)]))
    V[('arm', v)] &= nd.binary_erosion(IMG[v][..., 1] > 118, iterations=1) & (nd.binary_erosion(IMG[v][..., 1] > 172, iterations=3) | ~zz([(-200, 503), (200, 503), (200, 588), (-200, 588)]))
    V[('arm', v)] &= ~zz([(-200, 748), (200, 748), (200, 900), (-200, 900)]) | nd.binary_erosion(_skin(IMG[v]) & (IMG[v][..., 1] > 175), iterations=2)
    if v == 'sideL':
        a = IMG[v]; ck = zz([(-92, 745), (60, 745), (60, 990), (-92, 990)]) & ((a[..., 1] < 150) | (a[..., 2] - a[..., 1] > 75)); V[('leg', v)] &= ~nd.binary_dilation(ck, iterations=7)
    a = IMG[v]; area('cloth', v, zz([(30, 850), (185, 960), (195, 1060), (190, 1240), (30, 1240)]) & nd.binary_dilation(nd.binary_opening((a[..., 1] < 118) & FG[v], iterations=4), iterations=6))
area('cap', 'back', poly([(380, 150), (430, 145), (450, 162), (498, 152), (503, 115), (527, 115), (532, 152), (580, 162), (600, 145), (650, 150), (650, 345), (380, 345)]))
area('hairBack', 'back', poly([(360, 260), (660, 260), (670, 395), (640, 400), (615, 560), (400, 560), (390, 400), (355, 395)]) | rect(440, 540, 590, 594))
area('arm', 'back', poly([(620, 495), (700, 495), (725, 850), (670, 850), (675, 735), (645, 590)]) | rect(612, 430, 700, 492) | poly([(640, 400), (662, 392), (678, 432), (625, 432)]))
area('torso', 'back', poly([(445, 552), (482, 570), (486, 598), (545, 598), (550, 570), (585, 552), (592, 590), (560, 612), (512, 640), (470, 612), (438, 590)]))
area('skirt', 'back', poly([(550, 610), (595, 590), (730, 960), (715, 985), (680, 930), (590, 880), (545, 800), (545, 690)]))
area('leg', 'back', rect(518, 890, 606, 1420))
area('cloth', 'back', rect(585, 860, 735, 1220) & nd.binary_dilation(nd.binary_opening((IMG['back'][..., 1] < 118) & FG['back'], iterations=4), iterations=6))

clothS = nd.binary_closing(V[('cloth', 'sideL')], iterations=10)
_b = IMG['back']; hairB = nd.binary_closing(poly([(360, 260), (660, 260), (670, 395), (640, 400), (615, 560), (570, 600), (450, 600), (400, 560), (390, 400), (355, 395)]) & (_b[..., 1] < 165) & (_b[..., 2] - _b[..., 1] > 75) & FG['back'], iterations=3)
flapF = nd.binary_closing(V[('skirt', 'front')], iterations=8)
F = {}
def fill(part, view):
    if (part, view) not in F:
        m = V[(part, view)]
        ys, xs_ = np.nonzero(m); y0, y1, x0, x1 = ys.min() - 60, ys.max() + 60, xs_.min() - 120, xs_.max() + 120
        y0, x0 = max(0, y0), max(0, x0); m = m[y0:y1, x0:x1]; a = IMG[view][y0:y1, x0:x1]
        _, (iy, ix) = nd.distance_transform_edt(~m, return_indices=True)
        f = np.stack([nd.gaussian_filter(a[iy, ix][..., k], 0.35 if part == 'face' else 0.6) for k in range(3)], -1)
        F[(part, view)] = (f, y0, x0)
    return F[(part, view)]

def sampv(part, view, u, r):
    """colours of many points at once; u, r: arrays (picture px)"""
    f, y0, x0 = fill(part, view); u, r = np.asarray(u, float), np.asarray(r, float)
    c = {'front': CX + u, 'back': 515 - u, 'sideR': 605 - u, 'sideL': 419 + u}[view] - x0
    q = np.where(r < 105, r + LM[view][0] - 105, np.where(r > 1425, r + LM[view][-1] - 1425, np.interp(r, LM['front'], LM[view]))) - y0
    return np.stack([nd.map_coordinates(f[..., k], [np.clip(q, 0, f.shape[0] - 1), np.clip(c, 0, f.shape[1] - 1)], order=1) for k in range(3)], -1)

C = lambda *c: np.array(c, np.float32)
def P(x, r, z): return np.array([x * S, (FLOOR - r) * S, z * S])
def row_of(y): return FLOOR - y / S
CUBES, CHAIN = [], []
DARK, DARK2 = C(74, 32, 128), C(110, 62, 172)
def rgba(a, alpha=255):
    o = np.zeros(a.shape[:2] + (4,), np.uint8); o[..., :3] = np.clip(a, 0, 255); o[..., 3] = alpha; return o
def euler(R):
    """R = Rz(-rz) Ry(ry) Rx(-rx) -> Bedrock degrees (same convention as render.rot)"""
    ry = math.asin(np.clip(-R[2, 0], -1, 1)); return [-math.degrees(math.atan2(R[2, 1], R[2, 2])), math.degrees(ry), -math.degrees(math.atan2(R[1, 0], R[0, 0]))]
def frame(d, out):
    """box axes: -y along d, +z as close to out as possible"""
    y = -d / np.linalg.norm(d); z = np.array(out, float); z -= (z @ y) * y; z /= np.linalg.norm(z); return np.stack([np.cross(y, z), y, z], 1)
AX = {'north': ((1, 0, 0), (0, -1, 0), (0, 0, -1)), 'south': ((-1, 0, 0), (0, -1, 0), (0, 0, 1)), 'east': ((0, 0, -1), (0, -1, 0), (-1, 0, 0)),
      'west': ((0, 0, 1), (0, -1, 0), (1, 0, 0)), 'up': ((1, 0, 0), (0, 0, -1), (0, 1, 0)), 'down': ((1, 0, 0), (0, 0, 1), (0, -1, 0))}
def add(bone, cen, R, size, faces):
    c = dict(bone=bone, origin=[float(a - b / 2) for a, b in zip(cen, size)], size=[float(v) for v in size], faces=faces)
    if not np.allclose(R, np.eye(3), atol=1e-6): c['rot'] = euler(R); c['piv'] = [float(v) for v in cen]
    CUBES.append(c)
def crackglow(q): return np.where(q[..., 2] > 120, np.clip((q[..., 2] - q[..., 1] - 85) / 70, 0, 1), 0)
def skinless(n): return n
def obox(bone, part, cen, R, size, dens=24, skip=(), mirror=False, glow=None, plain=None, tint=1.0, dr=0, fr=False):
    """a turned box; every face takes the colours of the picture that looks at it"""
    fc = {}; half = np.array(size) / 2
    for f, (U, V_, Nn) in AX.items():
        if f in skip: continue
        U, V_, Nn = (np.array(v, float) for v in (U, V_, Nn)); lu, lv = float(abs(U) @ size), float(abs(V_) @ size)
        k = dens if f not in ('up', 'down') else dens / 3; w, h = max(1, round(lu * k)), max(1, round(lv * k))
        gu, gv = np.meshgrid((np.arange(w) + .5) / w - .5, (np.arange(h) + .5) / h - .5)
        loc = gu[..., None] * lu * U + gv[..., None] * lv * V_ + Nn * half; wp = loc @ R.T + cen; n = R @ Nn
        X, r, Z = wp[..., 0] / S, row_of(wp[..., 1]) + dr, wp[..., 2] / S; al = np.full(X.shape, 255.)
        if plain is not None: q = np.broadcast_to(np.array(plain, np.float32), X.shape + (3,)) * (1 if f != 'down' else .85); fc[f] = rgba(q[:1, :1]); continue
        if f in ('up', 'down'):
            q = sampv(part, 'front', X, r) * (.96 if f == 'up' else .84)
        elif abs(n[2]) > .5 or fr:
            v = 'front' if n[2] < 0 or fr else 'back'; u = X
            if v == 'back' and part == 'leg': u = np.where(X < 0, X, -(X - 6))
            if v == 'back' and part == 'arm': u = -abs(X)
            q = sampv(part, v, u, r)
            if v == 'front' and glow: al = 255 - GLOW_ALPHA * glow(q, X, r)
        else: q = sampv(part, 'sideR' if n[0] < 0 else 'sideL', Z, r)
        fc[f] = rgba(q * tint, al)
    add(bone, np.array(cen, float), R, size, fc)
def limb(bone, part, a, b, w, d, out=(0, 0, 1), over=0, **k):
    """box from a to b (x, row, z in picture px), w wide, d deep"""
    a, b = P(*a), P(*b); dr = b - a; ln = np.linalg.norm(dr); obox(bone, part, (a + b) / 2, frame(dr, out), [w * S, ln + over * S, d * S], **k)
def yawR(R, deg): a = math.radians(deg); return R @ np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
def round_(bone, part, a, b, w, d, over=2, **k):
    """a true eight-sided limb: every pair of faces is one slab. w x d in picture px"""
    A, B = P(*a), P(*b); v = B - A; ln = np.linalg.norm(v) + over * S; R = frame(v, (0, 0, 1)); c = (A + B) / 2; m = min(w, d); e = .4142 * m; ox, oz = (w - m) / 2, (d - m) / 2
    obox(bone, part, c, R, [(w - m + e) * S, ln, d * S], **k); obox(bone, part, c, R, [w * S, ln, (d - m + e) * S], **k); rd = ox + oz < 4
    for sx, sz in (((1, 1), (-1, 1)) if rd else ((1, 1), (-1, 1), (1, -1), (-1, -1))):
        o = np.array([sx * ox, 0, sz * oz]) * S; obox(bone, part, c + R @ o * (0 if rd else 1), yawR(R, 45 * sx * sz), [e * S, ln, m * S], **k)
def turned(bone, part, x, r, z, size, yaw=0, pitch=0, **k):
    a, b = math.radians(yaw), math.radians(pitch); Ry = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]]); Rx = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
    obox(bone, part, P(x, r, z), Ry @ Rx, [v * S for v in size], **k)
def block(bone, part, x, r, z, **k): limb(bone, part, ((x[0] + x[1]) / 2, r[0], (z[0] + z[1]) / 2), ((x[0] + x[1]) / 2, r[1], (z[0] + z[1]) / 2), x[1] - x[0], z[1] - z[0], **k)

# ---- thin plates with a cut-out shape ---------------------------------------------------------
def plate(bone, cen, R, w, h, out, inn=None, t=.05):
    fc = {'south': out}; fc['north'] = inn if inn is not None else out[:, ::-1]; add(bone, np.array(cen, float), R, [w, h, t], fc)
def picplate(bone, part, pol, z, dens=1.0, scale=1.0, img=None, glow=None, depth=0, side=C(170, 158, 188)):
    """a piece of the front picture, cut along a polygon (columns, rows), standing at depth z"""
    a = np.array(pol, float); x0, y0 = a.min(0); x1, y1 = a.max(0); k = 6; W, H = int((x1 - x0) * dens), int((y1 - y0) * dens)
    im = Image.new('L', (W * k, H * k)); ImageDraw.Draw(im).polygon([((x - x0) * dens * k, (y - y0) * dens * k) for x, y in pol], fill=255)
    m = np.array(im.resize((W, H), Image.BOX)) > 127
    gx, gy = np.meshgrid((np.arange(W) + .5) / dens + x0, (np.arange(H) + .5) / dens + y0)
    q = sampv(part, 'front', gx - CX, gy) if img is None else img(gx, gy)
    al = np.full(m.shape, 255.) - (GLOW_ALPHA * glow(q, gx - CX, gy) if glow else 0); t = rgba(q, al); t[~m] = 0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2; w, h = (x1 - x0) * S * scale, (y1 - y0) * S * scale
    add(bone, P(cx - CX, cy, z), np.eye(3), [w, h, .04], {'north': t, 'south': t[:, ::-1]})
    for n in range(1, depth + 1):   # solid look from the side: the same shape again, a little further back
        s_ = rgba(np.broadcast_to(side * (1 - .05 * n), t.shape[:2] + (3,)).copy()); s_[~m] = 0
        add(bone, P(cx - CX, cy, z + n * 3), np.eye(3), [w, h, .04], {'north': s_, 'south': s_[:, ::-1]})
def scale_plate(w, h, light, edge, root, ridge=1.0, notch=0.0):
    """one big pointed dragon scale: pale, bright rim, a ridge down the middle, shadow at the root"""
    v, u = np.meshgrid((np.arange(h) + .5) / h, ((np.arange(w) + .5) / w - .5) * 2, indexing='ij')
    half = np.where(v < .45, .86 + .14 * np.sin(v / .45 * math.pi / 2), np.clip(1 - (np.maximum(v - .45, 0) / .55) ** 1.7, 0, 1)); m = abs(u) <= half
    d = np.clip((half - abs(u)) / np.maximum(half, .05), 0, 1); tip = 1 - v
    q = edge + (light - edge) * np.clip(1.15 - 1.0 * v ** 1.6, 0, 1)[..., None]
    q = q * (1 + .05 * ridge * np.where(u < 0, 1, -1.2))[..., None]
    q = np.where(((abs(u) < 1.1 / w) & (v > .18) & (v < .93))[..., None], q + (255 - q) * .5, q)
    rim = (half - abs(u)) * w / 2 < 1.35; q = np.where((rim & (v > .30))[..., None], q + (255 - q) * .82, q)
    sh = np.clip((.52 - v) / .52, 0, 1)[..., None] ** 1.1; q = q * (1 - sh) + root * sh
    t = rgba(q); t[~m] = 0; return t

# ================================ body ==========================================================
E3 = np.eye(3); crk = lambda q, X, r: np.where((r > 752) & (r < 985), crackglow(q), 0)
block('body', 'torso', (-30, 26), (322, 392), (2, 48), skip=('east', 'west', 'south', 'up', 'down')); block('body', 'torso', (-29.8, 25.8), (322, 392), (2.4, 47.8), plain=C(*_ref) * C(.90, .80, .86))
block('body', 'torso', (-41, 39), (344, 362), (-8, 54)); block('body', 'torso', (-47, 45), (360, 380), (-13, 57))
limb('body', 'torso', (0, 380, 6), (0, 440, -20), 172, 74)                                   # collarbones, sloping forward
round_('body', 'torso', (0, 424, -2), (0, 512, -2), 164, 98)
SKINP = C(*_ref) * C(1.0, .985, .99)
for sg in (-1, 1):      # two rounded shapes, not one board
    turned('body', 'torso', sg * 45, 466, -72, (42, 46, 48), fr=True); turned('body', 'torso', sg * 63, 466, -69.5, (31, 46, 44), yaw=-sg * 40, fr=True); turned('body', 'torso', sg * 28, 466, -72, (25, 46, 42), yaw=sg * 36, fr=True)
    turned('body', 'torso', sg * 45, 440, -66, (56, 50, 20), pitch=54, fr=True); limb('body', 'torso', (sg * 24, 366, 22), (sg * 96, 392, 34), 30, 44, plain=SKINP); turned('body', 'torso', sg * 46, 487, -75, (48, 21, 38), pitch=-36, fr=True)
round_('body', 'torso', (0, 500, -4), (0, 540, -5), 134, 98); round_('body', 'torso', (-1, 534, -6), (-1, 580, -6), 122, 98); round_('body', 'torso', (-1, 574, -7), (-1, 612, -8), 140, 108)
block('body', 'torso', (-80, 80), (600, 624), (-74, 54))
picplate('body', 'torso', [(478 - 24, 370), (478, 342), (478 + 24, 370), (478, 399)], -23, depth=3)
def eyepic(gx, gy):
    k = 1.34; im = IMG['front']; y = 616 + (gy - 616) / k; x = 478 + (gx - 478) / k
    q = np.stack([nd.map_coordinates(im[..., c], [y, x], order=1) for c in range(3)], -1)
    slit = (abs(gx - 478) < 4.4 * np.clip(1 - ((gy - 616) / 19) ** 2, 0, 1)); return np.where(slit[..., None], C(16, 2, 32), q)
picplate('body', 'torso', [(478 - 54, 616), (478 - 24, 595), (478, 586), (478 + 24, 595), (478 + 54, 616), (478 + 24, 637), (478, 646), (478 - 24, 637)], -86, dens=1.3, img=eyepic,
         glow=lambda q, X, r: np.where((X / 28) ** 2 + ((r - 616) / 18) ** 2 < 1, .6 * crackglow(q), 0), depth=4)
block('body', 'torso', (-76, 76), (620, 726), (-58, 48), plain=DARK)
# arms: shoulder, three rings, upper arm | elbow | scale bracer, hand
for s, n in ((-1, 'right'), (1, 'left')):
    A, Fo = n + 'Arm', n + 'Fore'; q = lambda x, r, z: (s * x, r, z)
    for a, b, w in ((374, 384, 34), (381, 393, 46), (390, 404, 55), (401, 446, 60)): round_(A, 'arm', q(108, a, 37), q(109, b, 37), w, w, dr=max(0, 404 - a))      # a round shoulder
    round_(A, 'arm', q(112, 440, 37), q(121, 530, 35), 55, 57); round_(A, 'arm', q(120, 524, 35), q(131, 604, 31), 50, 53)
    for r, w in ((430, 70), (450, 77), (470, 83)): round_(A, 'arm', q(112 + (r - 430) * .1, r, 37), q(114 + (r - 430) * .1, r + 17, 37), w, w, dr=3); round_(A, 'arm', q(113, r + 14, 37), q(114, r + 22, 37), w - 11, w - 11, tint=.8)
    round_(Fo, 'arm', q(132.0, 598, 30), q(150.9, 664, 23), 64, 64); round_(Fo, 'arm', q(149.5, 660, 23), q(163.6, 708, 17), 57, 57); round_(Fo, 'arm', q(162.1, 704, 17), q(173.3, 744, 12), 51, 51)
    va = P(*q(132.0, 598, 30)) - P(*q(163.6, 708, 17)); Ra = frame(-va, (0, 0, 1))
    for i in range(8):          # the pointed scales of the cuff stand out a little
        t = math.radians(i * 45); Rt = yawR(Ra, i * 45); tl = math.radians(12); Rt = Rt @ np.array([[1, 0, 0], [0, math.cos(tl), -math.sin(tl)], [0, math.sin(tl), math.cos(tl)]]); g = math.radians(45)
        obox(Fo, 'arm', P(*q(132.2, 600, 30)) + Rt @ np.array([0, 0, -32 * S]), Rt @ np.array([[math.cos(g), -math.sin(g), 0], [math.sin(g), math.cos(g), 0], [0, 0, 1]]), [21 * S, 21 * S, 5 * S], dr=38)
    # hand: a small wrist, a rounded back of the hand, fingers folded loosely into the palm, the thumb across them
    h = lambda x, r, z: q(172 + x, r, 8 + z)      # x: outwards from the middle of the hand
    round_(Fo, 'arm', h(-1, 736, 4), h(0, 756, 2), 30, 32, plain=SKINP * .97); round_(Fo, 'arm', h(0, 750, 2), h(1, 786, -1), 30, 42, plain=SKINP)
    for i, z in enumerate((-15, -4.8, 5.4, 15)):
        k = (.97, 1.0, .97, .86)[i]; e = SKINP * (.99, .965, .985, .955)[i]
        limb(Fo, 'arm', h(7, 780, z - 1), h(8, 780 + 17 * k, z - 3), 13, 9.8, plain=e); limb(Fo, 'arm', h(10, 782 + 15 * k, z - 3), h(-7, 786 + 19 * k, z - 4), 11.5, 9.6, plain=e * .975); limb(Fo, 'arm', h(-5, 789 + 18 * k, z - 4), h(-9, 778 + 10 * k, z - 4), 9, 9.4, plain=e * .95)
    limb(Fo, 'arm', h(-3, 756, -14), h(-7, 777, -24), 12.5, 12.5, plain=SKINP * .985); limb(Fo, 'arm', h(-7, 774, -23), h(-8, 794, -21), 11, 11, plain=SKINP * .97)
# legs: thigh | knee | boot
for s, n in ((-1, 'right'), (1, 'left')):
    L, K = n + 'Leg', n + 'Shin'; q = lambda x, r, z: (-x if s < 0 else x + 6, r, z)
    tz = tab([(700, -12), (800, -13), (900, -9), (1012, -3)]); tw = tab([(700, 105), (790, 103), (860, 99), (930, 93), (1012, 86)])
    for a in range(700, 1010, 39): m_ = float(tw(a + 20)); round_(L, 'leg', q(48.5, a, float(tz(a))), q(48.5, a + 39, float(tz(a + 39))), m_, m_, over=1, glow=crk, skip=('up', 'down'))
    round_(L, 'leg', q(46, 1004, 4), q(46, 1036, 6), 78, 78, plain=SKINP)
    round_(K, 'leg', q(46, 1000, 0), q(46, 1056, 0), 98, 98); round_(K, 'leg', q(46, 1050, 8), q(45, 1172, 9), 80, 80); round_(K, 'leg', q(45, 1166, 10), q(42, 1296, 13), 61, 61)
    block(K, 'leg', (q(43, 0, 0)[0] - 31, q(43, 0, 0)[0] + 31), (1291, 1305), (-26, 52)); limb(K, 'leg', q(42, 1300, 13), q(43, 1362, 8), 56, 70)
    limb(K, 'leg', q(43, 1346, -26), q(43, 1398, -14), 74, 88); block(K, 'leg', (q(43, 0, 0)[0] - 37, q(43, 0, 0)[0] + 37), (1360, 1398), (-20, 50))
    block(K, 'leg', (q(43, 0, 0)[0] - 39, q(43, 0, 0)[0] + 39), (1394, 1425), (-86, -4)); block(K, 'leg', (q(43, 0, 0)[0] - 30, q(43, 0, 0)[0] + 30), (1396, 1425), (18, 50))
    kn = [(384, 1000), (412, 1014), (433, 980), (455, 1014), (479, 1000), (472, 1036), (433, 1064), (392, 1036)]
    picplate(K, 'leg', kn if s < 0 else [(962 - x, y) for x, y in kn], -54, depth=2, side=C(206, 184, 236))
# white scales growing out of her right thigh
WS = scale_plate(26, 40, C(244, 228, 255), C(218, 188, 248), C(170, 118, 226))
for ph, r, a, w, h, ap in ((34, 822, 10, 42, 84, 50), (72, 846, 4, 42, 88, 49.5), (14, 874, 14, 38, 80, 49.5), (56, 908, 6, 38, 80, 48), (30, 940, 10, 32, 66, 45)):
    t = math.radians(ph); n = np.array([-math.sin(t), 0, -math.cos(t)]); rad = ap / math.cos(math.radians((ph + 22.5) % 45 - 22.5)); u = np.array([-math.cos(t), 0, math.sin(t)])
    d = u * math.sin(math.radians(a)) + np.array([0, -1, 0]) + n * .07; d /= np.linalg.norm(d); c0 = P(-49, r, -11) + n * rad * S
    for t_ in range(4): plate('rightLeg', c0 + n * (.17 - .045 * t_), frame(d, n), w * S, h * S, WS if t_ == 0 else (WS * np.array([.80, .72, .90, 1])).astype(np.uint8), t=.045)

# ---- unrolling: a lock of hair, a horn, the tail, one scale is followed along its bend in the picture and laid out straight
def _nobg(k):      # the dark backdrop never gets into a texture: nearest colour of the figure instead
    m = nd.binary_erosion(nd.binary_closing(IMG[k].max(-1) > 100, iterations=1), iterations=3); _, (iy, ix) = nd.distance_transform_edt(~m, return_indices=True); a = IMG[k][iy, ix]
    return np.stack([nd.gaussian_filter(a[..., c], .45) for c in range(3)], -1)
RAW = {k: _nobg(k) for k in IMG}
from scipy.interpolate import PchipInterpolator as _Pc
def unroll(view, path, dens=.62, inset=.93, minw=5):
    """path: (column, row, full width) -> dict(tex (H, W, 3), w(t) relative width, L px, W px)"""
    p = np.array(path, float); d = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, :2], axis=0).T))]; f = _Pc(d, p); L = d[-1]; H = max(6, int(L * dens)); Wp = p[:, 2].max(); W = max(4, int(round(Wp * dens)))
    t = (np.arange(H) + .5) / H * L; q = f(t); dq = f.derivative()(t)[:, :2]; dq = np.stack([nd.gaussian_filter1d(dq[:, k], 4, mode='nearest') for k in (0, 1)], 1); dq /= np.linalg.norm(dq, axis=1)[:, None]
    n = np.stack([dq[:, 1], -dq[:, 0]], 1); u = ((np.arange(W) + .5) / W - .5)[None]; w = np.maximum(q[:, 2], minw)[:, None]
    uu = np.clip(u * Wp, -w / 2 * inset, w / 2 * inset); c = q[:, :1] + n[:, :1] * uu; r = q[:, 1:2] + n[:, 1:2] * uu
    tex = np.stack([nd.map_coordinates(RAW[view][..., k], [r, c], order=1, mode='nearest') for k in range(3)], -1)
    return dict(tex=tex, w=q[:, 2] / Wp, L=L, W=Wp, f=f, view=view)
def scale_from(view, path, w, h, dark=1.0):
    """one scale of the picture on a pointed plate, with its white rim"""
    st = unroll(view, path, dens=1.0, inset=.86); a = np.asarray(Image.fromarray(st['tex'].clip(0, 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)).astype(np.float32)
    v, u = np.meshgrid((np.arange(h) + .5) / h, ((np.arange(w) + .5) / w - .5) * 2, indexing='ij'); half = np.where(v < .42, .88 + .12 * np.sin(v / .42 * math.pi / 2), np.clip(1 - (np.maximum(v - .42, 0) / .58) ** 1.55, 0, 1)); m = abs(u) <= half
    rim = (half - abs(u)) * w / 2 < 1.2; a = np.where((rim & (v > .25))[..., None], a + (255 - a) * .55, a); sh = np.clip((.34 - v) / .34, 0, 1)[..., None]; a = a * (1 - sh * C(.27, .38, .12)); t = rgba(a * dark); t[~m] = 0; return t
# ================================ skirt =========================================================
skx, skb = tab([(598, 82), (640, 114), (690, 134), (730, 147), (770, 152), (830, 178), (890, 198), (980, 222), (1060, 232)]), tab([(598, 60), (620, 88), (690, 130), (750, 155), (820, 172), (900, 185), (985, 198), (1060, 205)])
def ring(r, th):
    """point on the skirt outline; th 0 = front, 180 = back (degrees), sign = side"""
    a = math.radians(th); rx = skx(r); zf, zb = -82, skb(r); c, s_ = math.cos(a), math.sin(a); e = 2 / 2.7
    return P(rx * math.copysign(abs(s_) ** e, s_), r, (zf + zb) / 2 - (zb - zf) / 2 * math.copysign(abs(c) ** e, c))
for r0, r1 in ((604, 655), (650, 700), (695, 744)): block('body', 'torso', (-skx(r0) + 16, skx(r0) - 16), (r0, r1), (-66, skb(r0) - 14), plain=DARK2)
SP = [[(520, 668, 40), (545, 690, 44), (563, 705, 30), (580, 717, 3)], [(545, 715, 44), (570, 742, 50), (585, 760, 32), (599, 775, 3)], [(556, 785, 48), (585, 822, 54), (600, 845, 34), (614, 863, 3)], [(583, 875, 50), (608, 915, 58), (627, 947, 34), (642, 967, 3)], [(583, 875, 50), (608, 915, 58), (627, 947, 34), (642, 967, 3)]]
SK = [scale_from('sideL', q, 34, 54) for q in SP]
SKI = [(a * np.array([.55, .42, .72, 1])).astype(np.uint8) for a in SK]
TIERS = [(598, 74, 6, 180, 'body'), (630, 80, 9, 180, 'body'), (666, 84, 10, 180, 'body'), (702, 92, 58, 180, 'skirtLow'), (740, 100, 70, 180, 'skirtLow'), (782, 104, 80, 176, 'skirtLow'), (826, 106, 90, 164, 'skirtLow'), (870, 104, 97, 152, 'skirtLow'), (914, 98, 104, 138, 'skirtLow')]
for n, (r, ln, t0, t1, bn) in enumerate(TIERS):
    arc = [t0]; th = t0
    while th < t1:            # even steps along the outline, about 40 px each
        a = ring(r + ln * .5, th); st = 1.0
        while np.linalg.norm(ring(r + ln * .5, th + st) - a) < 41 * S and st < 60: st += 1
        th += st; arc.append(th)
    k = (t1 - t0) / (arc[-1] - t0) if arc[-1] > t0 else 1; arc = [t0 + (v - t0) * k for v in arc]
    off = (n % 2) * .5 * (arc[1] - arc[0])
    for s in (-1, 1):
        for v in arc:
            v = min(v + off, 180)
            if v >= 179 and s > 0: continue
            sw = 7 * math.sin(math.radians(v)) + (5 if v < 60 else 0)      # points lean outward / back like in the picture
            a, b = ring(r, s * v), ring(r + ln, s * min(v + sw, 180)); o = np.array([a[0], 0, a[2] - 20 * S]) if v < 175 else np.array([0, 0, 1.])
            nn = o / np.linalg.norm(o); a = a - nn * .10; b = b + nn * (.24 + .02 * n); R = frame(b - a, nn); c = min(4, n // 2)
            plate(bn, (a + b) / 2, R, 66 * S, float(np.linalg.norm(b - a)), SK[c], SKI[c][:, ::-1])
# the purple strip in the middle of the front
gx, gy = np.meshgrid(np.arange(-17, 17) + .5, np.arange(646, 754) + .5); ta = rgba(sampv('tassel', 'front', gx, gy)); ta[gy > 752 - abs(gx) * 1.3] = 0
add('body', P(0, 700, -89), E3, [34 * S, 108 * S, .04], {'north': ta, 'south': ta[:, ::-1]})
# torn purple cloth under the scales: real cut-outs of the pictures
def cloth(view, u0, u1, r0, r1, mask, dens=.62):
    W, H = int((u1 - u0) * dens), int((r1 - r0) * dens); gu, gr = np.meshgrid((np.arange(W) + .5) / dens + u0, (np.arange(H) + .5) / dens + r0)
    q = sampv('cloth', view, gu, gr); cc = np.array([[vcol(view, a) for a in gu[0]]]); rr = np.array([vrow(view, a) for a in gr[:, 0]])[:, None]
    m = mask[np.clip(rr.astype(int), 0, 1535), np.clip(cc.astype(int), 0, 1023)]; m = nd.binary_closing(np.pad(m, 14), iterations=12)[14:-14, 14:-14]; lab, n = nd.label(m); m = lab == 1 + int(np.argmax(nd.sum(m, lab, range(1, n + 1))))
    first = np.where(m.any(0), m.argmax(0), 10 ** 6); m |= (np.arange(H)[:, None] < first) & (first < H)[None]      # goes up under the scales
    vv, uu = np.meshgrid((np.arange(H) + .5) / H, abs((np.arange(W) + .5) / W - .5) * 2, indexing='ij'); m &= uu < .42 + 1.6 * vv      # narrow at the top, so no corner pokes out between the scales
    m = nd.binary_opening(np.pad(m, 5), iterations=3)[5:-5, 5:-5]
    t = rgba(q * np.clip(.62 + .5 * np.linspace(0, 1, H), 0, 1)[:, None, None]); t[~m] = 0; return t
CF = cloth('front', -223, -101, 850, 1214, nd.binary_opening(clothF, iterations=3)); CS = cloth('sideL', 34, 192, 850, 1245, nd.binary_opening(clothS, iterations=3))
for s in (-1, 1):
    f = CF if s < 0 else CF[:, ::-1]
    for (a, b, w, o, t_, bn) in (((s * 146, 846, 146), (s * 166, 1206, 176), 116, (0, 0, 1), f, 'cloth'), ((s * 118, 830, 118), (s * 128, 1130, 146), 96, (s * .3, 0, 1), f, 'cloth')):
        a, b = P(*a), P(*b); t2_ = t_[:, ::-1]; plate(bn, (a + b) / 2, frame(b - a, o), w * S, float(np.linalg.norm(b - a)), t2_, t_)
    a, b = P(s * 160, 842, 92), P(s * 200, 1236, 110); si = CS if s > 0 else CS[:, ::-1]; plate('cloth', (a + b) / 2, frame(b - a, (s, 0, 0)), 128 * S, float(np.linalg.norm(b - a)), si, si[:, ::-1])

# ================================ hair, horns, tail: unrolled from the pictures ==================
def rowf(view, r): return float(np.interp(r, LM[view], LM['front'])) if LM[view][0] <= r <= LM[view][-1] else r - (LM[view][0] - 105)
def slab(st, pos, out, bone, thick=9, step=30, flip=False, low=None, tone=1.0, tipcut=True, wide=1.0):
    """put an unrolled lock on the model as a row of flat boxes. pos(column, row) -> (x, row, z) picture px; out(point) -> outward direction"""
    L, H, W = st['L'], *st['tex'].shape[:2]; n = max(2, int(round(L / step))); ts = np.linspace(0, L, n + 1); pts = [np.array(pos(*st['f'](t)[:2]), float) for t in ts]; P3 = [P(*q) for q in pts]
    # length in space can differ from the length in the picture (depth) - the texture just stretches
    for m in range(n):
        a, b = P3[m], P3[m + 1]; d = b - a; ln = float(np.linalg.norm(d)); ov = .22 if m else .05; ob = .06 if m < n - 1 else 0; mid = (pts[m] + pts[m + 1]) / 2; R = frame(d, out(mid))
        t0, t1 = ts[m] - ov / ln * (ts[1]), ts[m + 1] + ob / ln * ts[1]; h0, h1 = int(np.clip(t0 / L * H, 0, H - 2)), int(np.clip(math.ceil(t1 / L * H), 2, H)); tx = st['tex'][h0:h1].copy() * tone; ww = st['w'][h0:h1]; wm = ww.max()
        cw = max(2, int(round(W * wm))); x0 = (W - cw) // 2; tx = tx[:, x0:x0 + cw]; u = abs((np.arange(cw) + .5) / cw - .5) * 2; keep = u[None] <= np.maximum(ww[:, None] / wm, .5 / cw); taper = ww.min() / wm < .80 and tipcut
        if flip: tx = tx[:, ::-1]
        g = rgba(tx)
        if taper: g[~keep] = 0
        w = st['W'] * wm * S * wide; hh = ln + ov + ob; th = max(3, thick * (1 if not taper else (.6 if thick < 13 else .3))) * S; th = .02 if taper else th; cen = (a + b) / 2 - d / ln * (ov - ob) / 2 - R[:, 2] * th / 2
        fc = {'south': g}; inn = g.astype(np.float32); inn[..., :3] *= (.62, .50, .78); fc['north'] = inn.astype(np.uint8)[:, ::-1]
        if not taper:
            k = max(1, int(round(th * 24)))
            if thick < 13: fc['west'], fc['east'] = (rgba(np.repeat((tx[:, i] * C(.88, .78, .95))[:, None], k, 1)) for i in (min(2, cw - 1), max(0, cw - 3)))
            else:      # thick curls: the edge is painted like the front
                ix = np.linspace(0, cw - 1, k).round().astype(int); fc['west'] = rgba(tx[:, ix] * C(.97, .94, .99)); fc['east'] = rgba(tx[:, ix[::-1]] * C(.97, .94, .99))
            fc['up'] = rgba(np.repeat(tx[:1] * C(.95, .92, 1), k, 0)); 
            if m == n - 1: fc['down'] = rgba(np.repeat(tx[-1:] * C(.86, .76, .94), k, 0))
        add('hairLow' if low is not None and mid[1] > low else bone, cen, R, [w, hh, th], fc)
zs_ = tab([(100, 0), (112, 40), (130, 92), (155, 118), (175, 142), (200, 158), (225, 168), (250, 176), (275, 184), (300, 194), (350, 208), (400, 214), (560, 212), (610, 200)])
xs_ = tab([(100, 20), (112, 70), (125, 98), (140, 112), (160, 124), (180, 132), (210, 138), (240, 138), (262, 132), (300, 134), (360, 142), (480, 150), (600, 128), (680, 100)])
MX = -6    # the head sits a little to the side in the front picture
def posB(layer, k=1.0): return lambda c, r: ((515 - c) * k + MX, rowf('back', r), zs_(rowf('back', r)) * (1 - .22 * ((c - 515) / 135) ** 2) - layer * 11)
def posS(s, layer=0): return lambda c, r: (s * xs_(rowf('sideL', r)) * (1 - .30 * max(0, (c - 419 - 70) / 160) ** 2) + MX - s * layer * 10, rowf('sideL', r), c - 419)
radial = lambda m: (m[0] - MX, 0, m[2] - 50)
HB = lambda q, layer, bone='hairBack', k=1.0, wide=1.16, **kw: slab(unroll('back', q), posB(layer, k), lambda m: ((m[0] - MX) * .5, 0, 90), bone, low=400, wide=wide, **kw)
# plain dark hair underneath, so no gap shows skin or sky
CORE, DEEP = C(196, 158, 236), C(92, 34, 166)
for x, r, z in (((-56, 44), (110, 130), (-30, 80)), ((-98, 86), (128, 180), (-44, 104))): block('head', 'cap', x, r, z, tint=C(.90, .82, .97))
block('head', 'cap', (-112, 100), (178, 300), (-4, 132), plain=C(128, 92, 186))
for x, r, z, c in (((-112, 100), (256, 330), (54, 160), .55), ((-104, 92), (326, 420), (62, 180), .22), ((-92, 80), (416, 545), (80, 184), 0)): block('hairBack', 'hairBack', x, r, z, tint=C(.72, .60, .86))
# ---- back of the head, lower rows first
for q in ([(440, 498, 24), (438, 530, 18), (438, 557, 3)], [(585, 498, 24), (585, 530, 18), (584, 557, 3)], [(494, 455, 24), (491, 480, 20), (488, 500, 12)], [(535, 440, 22), (541, 478, 22), (552, 498, 3)]): HB(q, 2)
for q in ([(452, 458, 30), (432, 480, 28), (416, 502, 20), (415, 528, 3)], [(573, 458, 30), (590, 480, 28), (605, 502, 20), (606, 528, 3)], [(478, 490, 30), (472, 520, 30), (482, 545, 28), (491, 566, 24), (485, 596, 3)], [(556, 490, 30), (556, 522, 30), (541, 548, 28), (534, 570, 24), (538, 596, 3)], [(512, 470, 34), (512, 508, 32), (511, 538, 16), (511, 562, 3)]): HB(q, 1)
for q in ([(432, 330, 24), (416, 362, 28), (400, 395, 28), (402, 425, 24), (420, 450, 3)], [(606, 334, 24), (619, 366, 28), (628, 398, 28), (621, 428, 22), (599, 450, 3)], [(447, 360, 28), (437, 395, 32), (450, 425, 32), (470, 452, 28), (470, 478, 20), (455, 500, 3)], [(579, 366, 30), (588, 395, 34), (578, 420, 32), (556, 447, 28), (548, 470, 20), (552, 489, 3)], [(498, 362, 38), (505, 392, 36), (518, 418, 30), (516, 442, 20), (500, 463, 3)]): HB(q, .3)
for q in ([(442, 200, 30), (432, 248, 34), (427, 285, 36), (441, 315, 36), (462, 338, 26), (464, 366, 16), (450, 388, 3)], [(588, 205, 30), (598, 250, 34), (600, 288, 36), (582, 320, 34), (558, 345, 26), (554, 368, 16), (560, 388, 3)], [(500, 238, 28), (505, 280, 30), (500, 310, 28), (487, 334, 16), (478, 348, 3)], [(532, 312, 26), (524, 342, 28), (532, 368, 26), (550, 392, 16), (558, 410, 3)]): HB(q, -.4)
for q in ([(505, 118, 18), (500, 150, 22), (488, 192, 28), (469, 230, 24), (471, 256, 20), (486, 279, 3)], [(516, 112, 24), (518, 170, 30), (514, 222, 30), (520, 250, 26), (533, 272, 20), (540, 290, 3)], [(530, 135, 22), (538, 190, 26), (557, 232, 30), (572, 264, 28), (560, 292, 26), (536, 314, 16), (523, 336, 3)], [(494, 142, 24), (476, 176, 30), (450, 203, 30), (425, 218, 26), (402, 235, 3)], [(538, 142, 24), (555, 176, 30), (582, 203, 30), (605, 218, 26), (622, 235, 3)]): HB(q, -1.2, 'head')
# ---- both sides (the left picture, mirrored for the right)
SD = lambda q, layer=0, bone='head', **kw: [slab(unroll('sideL', q), posS(s, layer), lambda m, s=s: (s * 100, 0, max(0, m[2] - 60) * .7), bone, flip=s < 0, low=400, **kw) for s in (1, -1)]
for q in ([(520, 495, 26), (520, 540, 26), (530, 590, 20), (527, 630, 3)], [(545, 565, 24), (566, 594, 26), (578, 615, 24), (570, 640, 16), (565, 665, 3)], [(592, 545, 20), (592, 580, 16), (584, 615, 3)], [(603, 515, 20), (615, 545, 18), (613, 582, 3)]): SD(q, 1.6, 'hairBack')
for q in ([(568, 446, 24), (594, 470, 26), (602, 495, 22), (595, 525, 16), (602, 553, 3)], [(583, 396, 24), (600, 425, 28), (620, 455, 24), (622, 480, 14), (616, 500, 3)], [(570, 338, 24), (600, 358, 24), (615, 378, 22), (609, 400, 14), (603, 415, 3)], [(532, 348, 22), (560, 366, 24), (580, 386, 24), (582, 418, 6)]): SD(q, .9, 'hairBack')
for q in ([(505, 246, 26), (510, 285, 30), (535, 308, 30), (565, 318, 30), (598, 324, 24)],): SD(q, 0, 'hairBack', tipcut=False)
for q in ([(512, 212, 26), (542, 224, 28), (572, 233, 24)], [(508, 188, 26), (540, 199, 28), (568, 210, 24)], [(526, 238, 28), (558, 254, 28), (587, 267, 26)]): SD(q, .9, tipcut=False)
for q in ([(383, 132, 22), (430, 138, 26), (478, 153, 22)], [(384, 160, 24), (430, 163, 28), (468, 172, 28), (502, 186, 22)], [(388, 182, 26), (432, 190, 28), (470, 198, 28), (512, 209, 24)], [(400, 200, 24), (436, 209, 30), (478, 219, 30), (526, 234, 30)]): SD(q, .1, tipcut=False)
# curls that stick out to the sides: how far out comes from the front picture, how far back from the side picture
def curl(q, fr, **kw):
    fx = tab([(r, 474 - c) for c, r in fr])
    for s in (1, -1): slab(unroll('sideL', q), (lambda s: lambda c, r: (s * fx(rowf('sideL', r)) + MX, rowf('sideL', r), c - 419))(s), lambda m, s=s: (s * 100, 40, 25), 'hairBack', flip=s < 0, low=400, thick=26, **kw)
curl([(482, 246, 24), (485, 285, 28), (500, 312, 30), (520, 325, 28), (540, 336, 22)], [(350, 235), (352, 280), (338, 302), (320, 322)], tipcut=False)
curl([(472, 300, 24), (476, 345, 30), (500, 372, 34), (535, 385, 36), (560, 393, 32), (562, 424, 24), (566, 440, 14)], [(362, 290), (350, 335), (322, 362), (302, 378), (298, 400), (304, 440)], tipcut=False)
curl([(516, 410, 26), (530, 455, 30), (560, 475, 32), (583, 484, 28), (579, 506, 22), (577, 518, 14)], [(345, 395), (320, 430), (296, 452), (286, 470), (288, 505)], tipcut=False)
curl([(536, 474, 24), (545, 520, 28), (570, 540, 32), (583, 556, 26), (580, 578, 20), (578, 588, 14)], [(340, 455), (316, 505), (295, 530), (286, 550), (290, 575)], tipcut=False)
# ---- crown
for s in (1, -1):
    for q, pp in (([(384, 160, 24), (430, 163, 28), (468, 172, 28), (502, 186, 22)], [(8, 103, 4), (48, 108, 12), (84, 122, 26), (112, 150, 44)]), ([(388, 182, 26), (432, 190, 28), (470, 198, 28), (512, 209, 24)], [(8, 103, 34), (44, 109, 52), (78, 124, 74), (104, 152, 92)]),
                  ([(383, 132, 22), (430, 138, 26), (478, 153, 22)], [(6, 104, -22), (48, 110, -30), (86, 128, -34), (108, 152, -24)])):
        st = unroll('sideL', q); ar = np.array(pp, float); dd = np.r_[0, np.cumsum(np.linalg.norm(np.diff(ar, axis=0), axis=1))]; F3 = _Pc(dd / dd[-1], ar); g = st['f']; Lq = st['L']; tq = np.linspace(0, Lq, 60); cq = g(tq)[:, 0]
        slab(st, (lambda s, F3, cq: lambda c, r: (lambda v: (s * v[0] + MX, v[1], v[2]))(F3(np.interp(c, cq, np.linspace(0, 1, 60)))))(s, F3, cq), lambda m, s=s: (m[0] - MX, 200 - (m[1] - 100) * 2.2, m[2] - 20), 'head', flip=s < 0, thick=10, tipcut=False)
# ---- front: layered locks from the parting, fringe, the two long locks
def zf(c, r): x = abs(c - 474); return float(np.interp(r, [100, 118, 140, 170, 200, 240, 270], [-22, -48, -66, -78, -82, -80, -76])) + max(0, x - 50) ** 1.35 * .115
def FR(q, dz=0, mir=True, out=None, **kw):
    for s in ((1, -1) if mir else (1,)):
        slab(unroll('front', q), lambda c, r, s=s: ((c - CX) if s > 0 else (474 * 2 - c - CX), r, zf(c, r) + dz), lambda m: ((m[0] - MX) * .8, 0, -78 - max(0, 0)) if out is None else out(m), 'head', flip=s < 0, thick=kw.pop('thick', 10) if False else 10, **kw)
for q, dz in (([(446, 116, 20), (405, 116, 20), (368, 128, 18)], 6), ([(436, 134, 22), (392, 142, 24), (350, 162, 24)], 4), ([(432, 152, 22), (385, 166, 26), (340, 190, 26)], 2), ([(372, 190, 28), (348, 205, 30), (325, 222, 34)], 6)): FR(q, dz, tipcut=False)
FR([(432, 168, 30), (396, 181, 34), (361, 199, 30)], -7, mir=False, tipcut=False); FR([(428, 196, 22), (396, 214, 34), (372, 236, 32), (350, 257, 3)], -5, mir=False)
FR([(496, 140, 30), (514, 170, 36), (536, 199, 38), (562, 223, 38), (584, 248, 16)], -7, mir=False)
FR([(458, 114, 36), (452, 150, 42), (450, 184, 42), (454, 210, 34), (464, 240, 18), (478, 269, 3)], -10, mir=False)
LK = [(386, 246, 34), (388, 280, 34), (394, 305, 34), (408, 330, 34), (417, 350, 32), (416, 368, 32), (402, 390, 32), (388, 408, 26), (383, 424, 18), (386, 440, 4)]; zl = tab([(240, -30), (300, -32), (330, -34), (352, -36), (375, -56), (400, -72), (424, -92), (445, -102)])
for s in (1, -1): slab(unroll('front', LK), lambda c, r, s=s: ((c - CX) if s > 0 else (474 * 2 - c - CX), r, zl(r)), lambda m: (m[0] * .25, 0, -100), 'head', flip=s < 0, thick=20, step=24)
SD([(451, 246, 32), (451, 285, 32), (447, 320, 30), (438, 342, 14)], -.1, thick=12)
for sg in (1, -1):
    for z0, dn, o in ((-2, -34, 0), (24, -22, 3)): slab(unroll('front', LK), lambda c, r, z0=z0, dn=dn, o=o, sg=sg: (sg * (104 + o) - 6, r + dn, (c - 400) * .8 + z0), lambda m, sg=sg: (sg * 100, 0, 0), 'head', flip=sg < 0, thick=10, step=26)
# side sweep over the temple
SD([(372, 162, 22), (386, 198, 28), (412, 228, 30), (442, 243, 24), (477, 257, 3)], -.6)
# ---- face: the picture itself, crisp
import os as _os
FACE = _os.environ.get('FACE', 'A'); SKIN = C(*_ref)
_fm = nd.gaussian_filter((nd.distance_transform_edt(PF['face']) > 5).astype(np.float32), 2.0)
def pictureface(gx, gy, big, boost):
    """the face of the picture; big: how much larger the eyes get, boost: how much stronger lines and colours get"""
    c, r = gx.astype(float).copy(), gy.astype(float).copy()
    for ex in (433, 512):
        d = np.sqrt(((gx - ex) / 46) ** 2 + ((gy - 255) / 34) ** 2); k = 1 + (big - 1) * np.clip(1 - d ** 2.2, 0, 1); c = np.where(d < 1, ex + (gx - ex) / (1 + (k - 1) * .55), c); r = np.where(d < 1, 255 + (gy - 255) / k, r)
    q = sampv('face', 'front', c - CX, r); k = np.clip(nd.map_coordinates(_fm, [r, c], order=1) * 1.6, 0, 1); k = np.where((r > 238) & (r < 262) & (abs(c - 474) > 58) & (abs(c - 474) < 73), np.maximum(k, .9), k)[..., None]
    base = SKIN * (C(.955, .90, .93) + (C(.99, .965, .98) - C(.955, .90, .93)) * np.clip((gy - 185) / 70, 0, 1)[..., None]); d_ = q - SKIN; dark = np.clip(-d_.mean(-1, keepdims=True) - 10, 0, None)
    q = q + boost * (d_ * .55 - dark * C(.55, .85, .30)); return np.clip(q * k + base * (1 - k), 0, 255)
LID = ["..GGGGGGGG...", "LLLLLLLLLLLL.", "LWWWWWWWWWWLL", "..SDDDDDDDSsL", "..SDMKHHMDSs.", "...MMKHPMMs..", "...PMKPPPB...", "....BPPPB...."]
EC = {'L': C(92, 74, 132), 'G': C(178, 158, 208), 'W': C(255, 255, 255), 'S': C(250, 242, 254), 's': C(208, 190, 230), 'D': C(84, 22, 160), 'M': C(146, 56, 236), 'P': C(212, 148, 255), 'K': C(38, 6, 84), 'H': C(255, 255, 255), 'B': C(196, 128, 176)}
def pixelface():
    w, h = 44, 43; q = np.zeros((h, w, 3), np.float32); q[:] = C(255, 232, 234); u, v = np.meshgrid(np.arange(w), np.arange(h)); q[v < 12] = C(247, 208, 220); q[(v < 15) & (abs(u - 22) > 9)] = C(247, 208, 220); q[(u < 3) | (u > w - 4)] = C(247, 208, 220); q[v > 39] = C(247, 208, 220)
    for sd in (0, 1):
        X = (lambda k: k) if sd == 0 else (lambda k: w - 1 - k)
        for r, line in enumerate(LID):
            for k, ch in enumerate(line):
                if ch != '.': q[17 + r, X(5 + k)] = EC[ch]
        for k in range(9): q[13 + (k > 5), X(8 + k)] = C(170, 126, 204)
        for a, b in ((5, 28), (7, 26), (7, 30), (9, 28), (9, 32), (11, 30)): q[b:b + 2, [X(a), X(a + 1)]] = C(255, 250, 255); q[b + 1, X(a + 1)] = C(222, 200, 240)
        q[27, [X(14), X(15), X(16)]] = C(255, 212, 220)
    q[31, 22] = C(236, 178, 196); q[36, 19:26] = C(196, 104, 142); q[35, 26] = C(196, 104, 142); q[37, 21:24] = C(248, 200, 212); return q
_pf = pixelface()
def facetex(gx, gy):
    if FACE == 'C': return _pf[np.clip(((gy - 176) / 157 * 43).astype(int), 0, 42), np.clip(((gx - 392) / 162 * 44).astype(int), 0, 43)]
    return pictureface(gx, gy, *{'A': (1.0, .9), 'B': (1.42, 1.1)}[FACE])
FACEP = [(392, 176), (554, 176), (554, 262), (550, 282), (538, 300), (520, 315), (500, 326), (482, 332), (466, 332), (448, 326), (427, 315), (409, 300), (396, 282), (392, 262)]
eg = lambda q, X, r: np.where((r > 240) & (r < 266), .30 * crackglow(q), 0)
def clipx(pol, a, b):      # part of the outline between two columns
    from PIL import Image as I_
    lo = lambda f, c: float(np.interp(c, *zip(*f))); low = sorted([(x, y) for x, y in pol if y > 200] + []); L_ = lambda c: float(np.interp(c, [392, 396, 409, 427, 448, 466, 482, 500, 520, 538, 550, 554], [262, 282, 300, 315, 326, 332, 332, 326, 315, 300, 282, 262])); xs = np.linspace(a, b, 14); return [(a, 176)] + [(b, 176)] + [(x, L_(x)) for x in xs[::-1]]
FZ, BEV, YAW = -54, 24, 36       # the front is flat, the cheeks turn away
picplate('head', 'face', clipx(FACEP, 392 + BEV, 554 - BEV), FZ, img=facetex, dens=1.15, glow=eg)
for sg, a, b in ((-1, 392, 392 + BEV), (1, 554 - BEV, 554)):
    n0 = len(CUBES); picplate('head', 'face', clipx(FACEP, a, b), FZ, img=facetex, dens=1.15, glow=eg); c_ = CUBES[n0]; xi = ((392 + BEV) if sg < 0 else (554 - BEV)) - CX
    w = (b - a) / math.cos(math.radians(YAW)) * S; o = np.array(c_['origin']); sz = c_['size']; cy = o[1] + sz[1] / 2; ang = math.radians(YAW); cx = xi * S + sg * w / 2 * math.cos(ang); cz = FZ * S + w / 2 * math.sin(ang)
    f = c_['faces']; CUBES.pop(); add('head', np.array([cx, cy, cz]), np.array([[math.cos(-sg * ang), 0, math.sin(-sg * ang)], [0, 1, 0], [-math.sin(-sg * ang), 0, math.cos(-sg * ang)]]), [w, sz[1], .04], f)
sk = (C(247, 208, 220) if FACE == 'C' else SKIN * C(.98, .92, .95))
for x, r, z in (((-62, 52), (176, 308), (-52, 40)), ((-83, 73), (176, 280), (-36, 48)), ((-76, 66), (278, 296), (-38, 40)), ((-46, 36), (304, 322), (-52, 24)), ((-20, 10), (318, 330), (-52, 4))): block('head', 'face', x, r, z, plain=sk)
# ---- horns, ahoge, tail: four faces from the unrolled strip
def tube(st, pts, bones=None, bone='head', out=None, flat=1.0, n=None):
    pts = [P(*q) for q in pts]; ar = np.array(pts); dd = np.r_[0, np.cumsum(np.linalg.norm(np.diff(ar, axis=0), axis=1))]; F3 = _Pc(dd, ar); n = n or len(pts) - 1; ts = np.linspace(0, dd[-1], n + 1); H = st['tex'].shape[0]; W = st['tex'].shape[1]; R = E3; q = F3(0).copy(); par = 'body'
    for m in range(n):
        a, b = F3(ts[m]), F3(ts[m + 1]); d = b - a; ln = float(np.linalg.norm(d)); h0, h1 = int(m / n * H), max(int(m / n * H) + 2, int((m + 1) / n * H)); ww = st['w'][h0:h1]; wm = float(ww.mean()) if m < n - 1 else float(ww[0]) * .8; ov = .12
        cw = max(2, int(round(W * max(wm, .12)))); x0 = (W - cw) // 2; tx = st['tex'][max(0, h0 - 1):h1 + 1, x0:x0 + cw]; w = st['W'] * wm * S; f = {'south': rgba(tx), 'north': rgba(tx[:, ::-1] * C(.90, .84, .95)), 'east': rgba(tx * C(.96, .93, .98)), 'west': rgba(tx * C(.96, .93, .98)), 'up': rgba(tx[:1] * .9), 'down': rgba(tx[-1:] * C(.8, .7, .9))}
        if bones:
            Rn = R_to(d, R); bn = f'{bones}{m + 1}'; CHAIN_BONES.append((bn, par, [float(v) for v in q], euler((E3 if m == 0 else R).T @ Rn))); add(bn, q + np.array([0, -ln / 2, 0]), E3, [w, ln + ov * 2, w * flat], f); q = q + np.array([0, -ln, 0.]); R = Rn; par = bn
        else: add(bone, (a + b) / 2, frame(d, out(m / n)), [w, ln + ov * 2, w * flat], f)
def R_to(d, prev):
    a = prev @ np.array([0, -1., 0]); d = d / np.linalg.norm(d); v = np.cross(a, d); c = float(a @ d); K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]]); return (np.eye(3) + K + K @ K / (1 + c)) @ prev
CHAIN_BONES = []
hs = unroll('sideL', [(500, 158, 50), (535, 141, 50), (582, 133, 48), (632, 124, 42), (682, 103, 32), (714, 76, 20), (733, 42, 4)])
for s in (-1, 1): tube(hs, [(s * 34 + MX, 142, 62), (s * 52 + MX, 124, 108), (s * 78 + MX, 108, 156), (s * 104 + MX, 92, 202), (s * 126 + MX, 70, 240), (s * 140 + MX, 40, 266), (s * 147 + MX, 8, 280)], out=lambda t, s=s: (s, .25, -.2), n=9)
tube(unroll('front', [(462, 108, 24), (438, 86, 24), (424, 62, 24), (434, 42, 23), (456, 36, 21), (478, 43, 18), (484, 57, 12)]), [(-12, 110, -10), (-38, 86, -14), (-52, 62, -10), (-43, 42, -4), (-21, 35, 2), (1, 42, 6), (6, 58, 8)], out=lambda t: (0, 0, -1), n=8, flat=.8)
ts_ = unroll('back', [(512, 652, 50), (510, 700, 56), (509, 768, 60), (500, 840, 62), (482, 915, 60), (447, 990, 60), (400, 1066, 58), (345, 1136, 56), (298, 1204, 54), (275, 1272, 48), (287, 1332, 40), (327, 1372, 30), (412, 1393, 4)])
tube(ts_, [(0, 640, 62), (4, 700, 150), (9, 768, 198), (18, 840, 214), (38, 915, 222), (72, 990, 228), (118, 1066, 240), (172, 1136, 254), (216, 1204, 266), (238, 1272, 262), (228, 1332, 238), (188, 1372, 196), (108, 1390, 140)], bones='tail', n=12)
# ---- a slightly bigger head, so the face reads in the game (about 4.9 heads tall)
HK, HP = 1.15, np.array([0, (FLOOR - 338) * S, .3])
for c in CUBES:
    if c['bone'] in ('head', 'hairBack', 'hairLow'):
        o = np.array(c['origin']); c['origin'] = list(HP + (o - HP) * HK); c['size'] = [v * HK for v in c['size']]
        if 'piv' in c: c['piv'] = list(HP + (np.array(c['piv']) - HP) * HK)

def bones_def():
    """(name, parent, pivot, bind rotation)"""
    y = lambda r: (FLOOR - r) * S; z0 = [0, 0, 0]
    return [('root', None, [0, 0, 0], z0), ('waist', 'root', [0, y(640), 0], z0), ('body', 'waist', [0, y(640), 0], z0), ('head', 'body', [0, y(338), 0.4], z0),
            ('hairBack', 'head', [0, y(270), 110 * S], z0), ('hairLow', 'hairBack', [0, y(400), 150 * S], z0), ('skirtLow', 'body', [0, y(690), 0], z0),
            ('rightArm', 'body', [-108 * S, y(398), 38 * S], z0), ('leftArm', 'body', [108 * S, y(398), 38 * S], z0),
            ('rightFore', 'rightArm', [-128 * S, y(592), 35 * S], z0), ('leftFore', 'leftArm', [128 * S, y(592), 35 * S], z0),
            ('rightItem', 'rightFore', [-172 * S, y(825), 20 * S], z0), ('leftItem', 'leftFore', [172 * S, y(825), 20 * S], z0),
            ('rightLeg', 'root', [-44 * S, y(720), -10 * S], z0), ('leftLeg', 'root', [50 * S, y(720), -10 * S], z0),
            ('rightShin', 'rightLeg', [-46 * S, y(1006), 14 * S], z0), ('leftShin', 'leftLeg', [52 * S, y(1006), 14 * S], z0), ('cloth', 'skirtLow', [0, y(860), 60 * S], z0)] + CHAIN_BONES

def pack(cubes, W=1024):
    """equal pictures share one spot"""
    seen, rects = {}, []
    for ci, c in enumerate(cubes):
        for f, a in c['faces'].items():
            if (a == a[0, 0]).all(): a = a[:1, :1]
            key = (a.shape, a.tobytes()); seen.setdefault(key, []).append((ci, f))
            if len(seen[key]) == 1: rects.append((a.shape[0], a.shape[1], key, a))
    rects.sort(key=lambda r: (-r[0], -r[1])); tex = np.zeros((8192, W, 4), np.uint8); x = y = shelf = 0
    for h, w, key, a in rects:
        if x + w > W: x, y, shelf = 0, y + shelf, 0
        tex[y:y + h, x:x + w] = a
        for ci, f in seen[key]: cubes[ci].setdefault('uv', {})[f] = (x, y, w, h)
        x += w; shelf = max(shelf, h)
    used = y + shelf; return tex[:1 << (used - 1).bit_length()], used

def geometry(cubes, tw, th):
    r3 = lambda v: [round(float(a), 4) for a in v]; bones = []
    for name, parent, pivot, ro in bones_def():
        bb = {'name': name, 'pivot': r3(pivot)}
        if parent: bb['parent'] = parent
        if any(abs(v) > 1e-6 for v in ro): bb['rotation'] = r3(ro)
        cs = []
        for c in cubes:
            if c['bone'] != name or not c.get('uv'): continue
            uv = {}
            for f, (u, v, w, h) in c['uv'].items():
                if f == 'up': uv[f] = {'uv': [u + w, v + h], 'uv_size': [-w, -h]}
                elif f == 'down': uv[f] = {'uv': [u + w, v], 'uv_size': [-w, h]}
                else: uv[f] = {'uv': [u, v], 'uv_size': [w, h]}
            o0 = r3(c['origin']); o1 = r3([a + b for a, b in zip(c['origin'], c['size'])])
            cs.append({'origin': o0, 'size': [round(b - a, 4) for a, b in zip(o0, o1)], 'inflate': 0.0, 'uv': uv, **({'pivot': r3(c['piv']), 'rotation': r3(c['rot'])} if 'rot' in c else {})})
        if cs: bb['cubes'] = cs
        bones.append(bb)
    return {'format_version': '1.12.0', 'minecraft:geometry': [{'description': {'identifier': 'geometry.aic.gpt', 'texture_width': tw, 'texture_height': th,
            'visible_bounds_width': 4, 'visible_bounds_height': 3, 'visible_bounds_offset': [0, 1.25, 0]}, 'bones': bones}]}

def whiten(cubes):
    """white is the main colour: light lilac goes to white, deep purple, lines and skin stay"""
    st = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1)); done = {}
    for c in cubes:
        for f, a in c['faces'].items():
            if id(a) in done: c['faces'][f] = done[id(a)]; continue
            q = a[..., :3].astype(np.float32); R, G, B = q[..., 0], q[..., 1], q[..., 2]
            w = (st(B - R, 0, 12) * st(G, 90, 235))[..., None]; lum = (.3 * R + .45 * G + .25 * B)[..., None]
            n = np.clip(lum * 1.07 + 6, 0, 250) * np.array([1.0, .98, 1.04], np.float32); o = a.copy(); o[..., :3] = np.clip(q * (1 - .82 * w) + n * .82 * w, 0, 255); o[a[..., :3].max(-1) == 0] = a[a[..., :3].max(-1) == 0]
            done[id(a)] = o; c['faces'][f] = o
if __name__ == '__main__':
    import pickle, time; t = time.time(); cubes = CUBES; whiten(cubes); tex, used = pack(cubes)
    from collections import Counter; print(len(cubes), 'cubes', Counter(c['bone'] for c in cubes).most_common(14)); print('texture rows', used, tex.shape, 'time', round(time.time() - t, 1))
    pickle.dump((cubes, tex), open('/home/claude/work/gpt3.pkl', 'wb'))
