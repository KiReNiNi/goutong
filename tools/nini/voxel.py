"""妮妮 (nidouKing) player model straight from the three-view picture (ref/clean.png, made by clean.py).

Shape: per horizontal slice, the front outline gives x, the side outline gives z (like 豆豆大王).
Then parts are cut out so they can move like a player: arms (sleeve + hand), legs (inside the open
coat), the coat tail (hip to hem, lifts and flies back when running), the head (hood).
Colour: every face takes its colours from the view that looks at it.

Model space: Bedrock geometry pixels, front = -z, character's right = -x, feet at y = 0.
"""
import json, math, os
import numpy as np
from PIL import Image
from scipy import ndimage as nd

D = os.path.dirname(os.path.abspath(__file__))
REF = os.path.join(D, 'ref', 'clean.png')
FLOOR, TOP = 862, 70          # picture rows of the boot sole / cat-ear tip
HEIGHT = 33.0                 # model px from sole to ear tip
S = HEIGHT / (FLOOR - TOP)    # model px per picture px (1/24)
VOX = 1 / 3
T = 2                         # texels per voxel side
CXF, ZC, CXB = 341, 870, 1434 # picture columns of x=0 (front), z=0 (side), x=0 (back)
PANEL = dict(front=(130, 560), side=(690, 1030), back=(1210, 1650))

ROW_NECK, ROW_SHOULDER, ROW_HIP, ROW_HAND, HEM = 322, 398, 535, 580, 724
SLEEVE_END = 549              # sleeve cuff bottom
ROW_TAIL2 = 632               # the coat tail bends here too (two pieces, like cloth)
ARM_IN = 98                   # picture px from the middle where the sleeves start
SLEEVE_Z = (790, 915)         # side-view columns of the sleeve
HAND_Z = (828, 892)           # side-view columns of the hand
HANDS = ((173, 214), (476, 513))  # front-view columns of the hands
LEG_Z = (822, 918)            # side-view columns of the socks (legs inside the coat)
THIGH = ((None, 346), (355, None))
def flap_l(r): return 301 - (r - ROW_HIP) * 29 / 189  # inner edge of the coat flaps (front view)
def flap_r(r): return 419 + (r - ROW_HIP) * 36 / 189
# the hood opening: half-width of the face/hair inside the rim (front) and where the rim is (side)
def _interp(r, pts): return float(np.interp(r, [p[0] for p in pts], [p[1] for p in pts]))
RIM_W = [(128, 75), (160, 115), (200, 136), (250, 142), (300, 128), (322, 105)]
RIM_C = [(110, 905), (130, 928), (200, 912), (250, 887), (300, 895), (322, 902)]

img = np.array(Image.open(REF).convert('RGB')).astype(np.float32)
bgc = np.array([225, 225, 230], np.float32)
mask = np.sqrt(((img - bgc) ** 2).sum(-1)) > 30
mask[:TOP - 2] = False; mask[FLOOR + 1:] = False

def _panel(name):
    a, b = PANEL[name]
    m = nd.binary_fill_holes(nd.binary_opening(mask[:, a:b], iterations=1))
    lab, n = nd.label(m)
    sizes = nd.sum(m, lab, range(1, n + 1))
    m = lab == (1 + int(np.argmax(sizes)))
    sub = img[:, a:b].copy()
    inner = nd.binary_erosion(m, iterations=2)
    _, (iy, ix) = nd.distance_transform_edt(~inner, return_indices=True)
    fill = sub[iy, ix]
    fill = np.stack([nd.gaussian_filter(fill[..., k], 0.8) for k in range(3)], -1)
    return m, fill
M, F = {}, {}
for k in PANEL: M[k], F[k] = _panel(k)
from glowmask import glow_mask
_G = glow_mask(img)
G = {k: _G[:, a:b] for k, (a, b) in PANEL.items()}
GLOW_ALPHA = 190  # a fully glowing texel gets alpha 255-190 (entity_emissive_alpha: less alpha = more glow)

def glow_at(face, b, x, y, z, inner, hl):
    if inner or hl or face in ('up', 'down'): return 0.0
    r = row_of(y)
    if b in ('rightLeg', 'leftLeg') and r < HEM: return 0.0
    if b in ('tail', 'tailLow') and flap_l(r) < fx_of(x) < flap_r(r) and face != 'south': return 0.0
    view, u = {'north': ('front', x), 'south': ('back', x), 'east': ('side', z), 'west': ('side', z)}[face]
    g = G[view]
    c = int(np.clip(round(col(view, u)), 0, g.shape[1] - 1)); rr = int(np.clip(round(r), 0, g.shape[0] - 1))
    return float(g[rr, c])

def _smooth(m, r0, r1, win, step_px):
    """even out the outline from row to row: fewer little ledges"""
    rows = range(r0, r1)
    lo = np.array([np.nonzero(m[r])[0].min() if m[r].any() else -1 for r in rows], float)
    hi = np.array([np.nonzero(m[r])[0].max() if m[r].any() else -1 for r in rows], float)
    ok = lo >= 0
    lo2, hi2 = nd.median_filter(lo, win), nd.median_filter(hi, win)
    lo2 = np.floor(lo2 / step_px) * step_px; hi2 = np.ceil(hi2 / step_px) * step_px
    for n, r in enumerate(rows):
        if ok[n]: m[r] = False; m[r, int(lo2[n]):int(hi2[n]) + 1] = True
_smooth(M['side'], 100, ROW_NECK - 10, 9, 24)  # hood: whole-pixel steps
_smooth(M['side'], ROW_NECK - 10, HEM, 25, 8)
_smooth(M['front'], 100, ROW_NECK - 10, 9, 12)
_smooth(M['front'], ROW_SHOULDER, HEM, 15, 8)

def row_of(y): return FLOOR - y / S
# picture column (inside the panel) of a model coordinate
def col(view, u):
    a = PANEL[view][0]
    if view == 'front': return CXF + u / S - a
    if view == 'side': return ZC - u / S - a
    return CXB - u / S - a

def sample(view, u, y):
    f = F[view]
    c = float(np.clip(col(view, u), 0, f.shape[1] - 1.001)); r = float(np.clip(row_of(y), 0, f.shape[0] - 1.001))
    c0, r0 = int(c), int(r); fc, fr = c - c0, r - r0
    return (f[r0, c0] * (1 - fc) * (1 - fr) + f[r0, c0 + 1] * fc * (1 - fr)
            + f[r0 + 1, c0] * (1 - fc) * fr + f[r0 + 1, c0 + 1] * fc * fr)

def inside(view, u, y):
    c, r = int(round(col(view, u))), int(round(row_of(y)))
    m = M[view]
    return 0 <= r < m.shape[0] and 0 <= c < m.shape[1] and m[r, c]

# ---- voxel grid
xs = np.arange(-9, 9, VOX) + VOX / 2
zs = np.arange(-8, 8, VOX) + VOX / 2
NY, NX, NZ = int(round(HEIGHT / VOX)), len(xs), len(zs)
occ = np.zeros((NY, NX, NZ), bool)
bone = np.full((NY, NX, NZ), '', object)
fx_of = lambda x: CXF + x / S   # front-view column of x
sz_of = lambda z: ZC - z / S    # side-view column of z
for j in range(NY):
    y = (j + 0.5) * VOX
    r = row_of(y)
    fx = np.array([inside('front', x, y) for x in xs])
    sz = np.array([inside('side', z, y) for z in zs])
    for i, x in enumerate(xs):
        if not fx[i]: continue
        c = fx_of(x)
        for k, z in enumerate(zs):
            if not sz[k]: continue
            cs = sz_of(z)
            b = None
            if r < ROW_NECK:
                b = 'head'
                if r > 128 and abs(c - CXF) > _interp(r, RIM_W) and cs > _interp(r, RIM_C): continue  # in front of the hood rim
            elif ROW_SHOULDER <= r < SLEEVE_END and abs(c - CXF) > ARM_IN and not (r >= ROW_HIP and any(h0 <= c <= h1 for h0, h1 in HANDS)):  # sleeve
                if cs > SLEEVE_Z[1]: continue
                b = ('rightArm' if x < 0 else 'leftArm') if cs >= SLEEVE_Z[0] else ('body' if r < ROW_HIP else 'tail')
            elif r >= ROW_HIP:
                hand = any(h0 <= c <= h1 for h0, h1 in HANDS) and r < ROW_HAND
                beside = (c < HANDS[0][0] or c > HANDS[1][1]) and r < ROW_HAND  # coat edge outside the hands
                if hand or beside:
                    if cs > HAND_Z[1]: continue
                    if cs >= HAND_Z[0] and hand: b = 'rightArm' if x < 0 else 'leftArm'
                    else: b = 'tail'
                elif r >= HEM:
                    b = 'rightLeg' if c < 350 else 'leftLeg'
                elif flap_l(r) < c < flap_r(r):  # the open front of the coat: legs, air in front, coat behind
                    if cs > LEG_Z[1]: continue
                    if cs >= LEG_Z[0]:
                        if c <= THIGH[0][1]: b = 'rightLeg'
                        elif c >= THIGH[1][0]: b = 'leftLeg'
                        else: continue
                    else: b = 'tail'
                else: b = 'tail'
            else: b = 'body'
            occ[j, i, k] = True; bone[j, i, k] = b

for j in range(NY):
    if row_of((j + 0.5) * VOX) >= ROW_TAIL2: bone[j][bone[j] == 'tail'] = 'tailLow'

# The coat tail is a thin shell (about 1 px of cloth), hollow inside, so when it flies up you see the
# lining and the legs, not a solid block.
SHELL = 3  # voxels
hol = np.zeros_like(occ)
for j in range(NY):
    t = (bone[j] == 'tail') | (bone[j] == 'tailLow')
    if not t.any(): continue
    d = nd.distance_transform_cdt(np.pad(occ[j], 1), metric='chessboard')[1:-1, 1:-1]
    cut = t & (d > SHELL)
    occ[j][cut] = False; bone[j][cut] = ''; hol[j] = cut

# drop stray specks of each part
for b in set(bone[occ]):
    m = occ & (bone == b)
    lab, n = nd.label(m)
    if n > 1:
        sizes = nd.sum(m, lab, range(1, n + 1)); keep = 1 + int(np.argmax(sizes))
        for q in range(1, n + 1):
            if q != keep and sizes[q - 1] < 30: occ[lab == q] = False

def boxes():
    out = []; used = np.zeros_like(occ)
    for j in range(NY):
        for i in range(NX):
            for k in range(NZ):
                if not occ[j, i, k] or used[j, i, k]: continue
                b = bone[j, i, k]
                ok = lambda jj, ii, kk: occ[jj, ii, kk] and not used[jj, ii, kk] and bone[jj, ii, kk] == b
                i1 = i
                while i1 + 1 < NX and ok(j, i1 + 1, k): i1 += 1
                k1 = k
                while k1 + 1 < NZ and all(ok(j, ii, k1 + 1) for ii in range(i, i1 + 1)): k1 += 1
                j1 = j
                while j1 + 1 < NY and all(ok(j1 + 1, ii, kk) for ii in range(i, i1 + 1) for kk in range(k, k1 + 1)): j1 += 1
                used[j:j1 + 1, i:i1 + 1, k:k1 + 1] = True
                out.append((b, i, i1, j, j1, k, k1))
    return out
BOX = boxes()

def solid(j, i, k): return 0 <= j < NY and 0 <= i < NX and 0 <= k < NZ and occ[j, i, k]
def hollow(j, i, k): return 0 <= j < NY and 0 <= i < NX and 0 <= k < NZ and hol[j, i, k]

LINING = np.array([58, 22, 58], np.float32)  # inside of the coat
def lining(x, y, z):  # a little cloth texture, a few faint stitches
    q = int(x * 3 + 100) * 7919 + int(y * 3 + 100) * 104729 + int(z * 3 + 100) * 1299709
    n = ((q * 2654435761) >> 7) % 17 - 8
    stitch = 1.35 if int(round(y * 3)) % 12 == 0 else 1.0
    return (LINING + n) * stitch

def colour(face, b, x, y, z, inner, hl=False):
    r = row_of(y)
    if hl: return lining(x, y, z) * {'north': 1.1, 'south': 0.95, 'up': 0.8, 'down': 1.0}.get(face, 0.9)  # inside of the coat
    if b == 'body' and face == 'down': return LINING * 0.8
    c, cs = fx_of(x), sz_of(z)
    legish = b in ('rightLeg', 'leftLeg')
    if inner: f = 0.62
    else: f = 1.0
    if legish and r < HEM:  # thigh / sock inside the coat: front picture colours all round
        xe = x
        if face in ('east', 'west'): xe = x + (0.25 if face == 'east' else -0.25)
        k = {'north': 1, 'south': 0.8, 'east': 0.88, 'west': 0.88, 'up': 0.7, 'down': 0.7}[face]
        return sample('front', xe, y) * k * f
    if b in ('tail', 'tailLow') and flap_l(r) < c < flap_r(r) and face != 'south':
        return lining(x, y, z) * (1.15 if face == 'north' else 0.9) * f  # back of the coat seen from inside
    if b in ('tail', 'tailLow') and face in ('east', 'west') and r < HEM:
        # inner edge of a flap (facing the legs) -> lining
        if (face == 'west' and c < flap_l(r) + 30 and x < 0) or (face == 'east' and c > flap_r(r) - 30 and x > 0):
            if cs > LEG_Z[0] - 40: return lining(x, y, z) * f
    if face == 'north': return sample('front', x, y) * f
    if face == 'south': return sample('back', x, y) * f
    if face in ('east', 'west'): return sample('side', z, y) * f
    if face == 'up':
        return (sample('side', z, y - VOX / 2) * 0.5 + sample('front', x, y - VOX / 2) * 0.5) * 0.78 * f
    return (sample('front', x, y) * 0.5 + sample('side', z, y) * 0.5) * 0.92 * f  # undersides: the game shades them already

def build():
    out = []
    for (b, i0, i1, j0, j1, k0, k1) in BOX:
        x0, x1 = xs[i0] - VOX / 2, xs[i1] + VOX / 2
        y0, y1 = j0 * VOX, (j1 + 1) * VOX
        z0, z1 = zs[k0] - VOX / 2, zs[k1] + VOX / 2
        fd = {}
        def make(face, nu, nv, cell, world):
            a = np.zeros((nv * T, nu * T, 4), np.uint8); vis = False
            for cu in range(nu):
                for cv in range(nv):
                    _, (nj, ni, nk) = cell(cu, cv)
                    nb = solid(nj, ni, nk)
                    if nb and bone[nj, ni, nk] == b: continue
                    hl = b in ('tail', 'tailLow') and hollow(nj, ni, nk)
                    vis = True
                    for tu in range(T):
                        for tv in range(T):
                            fu, fv = (cu + (tu + 0.5) / T) / nu, (cv + (tv + 0.5) / T) / nv
                            x, y, z = world(fu, fv)
                            a[cv * T + tv, cu * T + tu, :3] = np.clip(colour(face, b, x, y, z, nb, hl), 0, 255)
                            a[cv * T + tv, cu * T + tu, 3] = 255 - int(round(GLOW_ALPHA * glow_at(face, b, x, y, z, nb, hl)))
            if vis: fd[face] = a
        ni_, nj_, nk_ = i1 - i0 + 1, j1 - j0 + 1, k1 - k0 + 1
        L = lambda a0, a1, t: a0 + (a1 - a0) * t
        make('north', ni_, nj_, lambda cu, cv: ((j1 - cv, i0 + cu, k0), (j1 - cv, i0 + cu, k0 - 1)), lambda fu, fv: (L(x0, x1, fu), L(y1, y0, fv), z0))
        make('south', ni_, nj_, lambda cu, cv: ((j1 - cv, i1 - cu, k1), (j1 - cv, i1 - cu, k1 + 1)), lambda fu, fv: (L(x1, x0, fu), L(y1, y0, fv), z1))
        make('east', nk_, nj_, lambda cu, cv: ((j1 - cv, i0, k1 - cu), (j1 - cv, i0 - 1, k1 - cu)), lambda fu, fv: (x0, L(y1, y0, fv), L(z1, z0, fu)))
        make('west', nk_, nj_, lambda cu, cv: ((j1 - cv, i1, k0 + cu), (j1 - cv, i1 + 1, k0 + cu)), lambda fu, fv: (x1, L(y1, y0, fv), L(z0, z1, fu)))
        make('up', ni_, nk_, lambda cu, cv: ((j1, i0 + cu, k1 - cv), (j1 + 1, i0 + cu, k1 - cv)), lambda fu, fv: (L(x0, x1, fu), y1, L(z1, z0, fv)))
        make('down', ni_, nk_, lambda cu, cv: ((j0, i0 + cu, k0 + cv), (j0 - 1, i0 + cu, k0 + cv)), lambda fu, fv: (L(x0, x1, fu), y0, L(z0, z1, fv)))
        out.append(dict(bone=b, origin=[x0, y0, z0], size=[x1 - x0, y1 - y0, z1 - z0], faces=fd))
    return out

def pack(cubes, size):
    rects = sorted(((a.shape[0], a.shape[1], ci, f) for ci, c in enumerate(cubes) for f, a in c['faces'].items()), key=lambda r: -r[0])
    tex = np.zeros((size, size, 4), np.uint8)
    x = y = shelf = 0
    for h, w, ci, f in rects:
        if x + w > size: x, y, shelf = 0, y + shelf, 0
        if y + h > size: raise RuntimeError('texture full')
        tex[y:y + h, x:x + w] = cubes[ci]['faces'][f]
        cubes[ci].setdefault('uv', {})[f] = (x, y, w, h)
        x += w; shelf = max(shelf, h)
    return tex, y + shelf

def y_(r): return round((FLOOR - r) * S, 3)
def z_tail_front(row=ROW_HIP, name='tail'):
    js = int((FLOOR - row) * S / VOX) - 1
    ks = [k for k in range(NZ) if (bone[js, :, k] == name).any()]
    return round(float(zs[min(ks)] - VOX / 2), 3)

def bones_def():
    hx = lambda c: round((c - CXF) * S, 3)
    hz = round((ZC - (HAND_Z[0] + HAND_Z[1]) / 2) * S + 1, 3)
    hy = y_(ROW_HAND) + 3
    return [
        ('root', None, [0, 0, 0]),
        ('waist', 'root', [0, y_(ROW_HIP), 0]),
        ('body', 'waist', [0, y_(ROW_NECK), 0]),
        ('head', 'body', [0, y_(ROW_NECK), 0]),
        ('tail', 'body', [0, y_(ROW_HIP), z_tail_front()]),
        ('tailLow', 'tail', [0, y_(ROW_TAIL2), z_tail_front(ROW_TAIL2, 'tailLow')]),
        ('rightArm', 'body', [-5, y_(ROW_SHOULDER) - 1.5, 0.5]),
        ('rightItem', 'rightArm', [hx(sum(HANDS[0]) / 2), hy, hz]),
        ('leftArm', 'body', [5, y_(ROW_SHOULDER) - 1.5, 0.5]),
        ('leftItem', 'leftArm', [hx(sum(HANDS[1]) / 2), hy, hz]),
        ('rightLeg', 'root', [-1.1, y_(ROW_HIP), 0]),
        ('leftLeg', 'root', [1.8, y_(ROW_HIP), 0]),
    ]

def geometry(cubes, tw, th):
    r3 = lambda v: [round(float(a), 4) for a in v]
    bones = []
    for name, parent, pivot in bones_def():
        bb = {'name': name, 'pivot': r3(pivot)}
        if parent: bb['parent'] = parent
        cs = []
        for c in cubes:
            if c['bone'] != name or not c.get('uv'): continue
            uv = {}
            for f, (u, v, w, h) in c['uv'].items():
                if f == 'up': uv[f] = {'uv': [u + w, v + h], 'uv_size': [-w, -h]}
                elif f == 'down': uv[f] = {'uv': [u + w, v], 'uv_size': [-w, h]}
                else: uv[f] = {'uv': [u, v], 'uv_size': [w, h]}
            o0 = r3(c['origin']); o1 = r3([a + b for a, b in zip(c['origin'], c['size'])])
            # size from rounded corners (no hairline gaps between neighbours) + a tiny overlap so no cracks show
            cs.append({'origin': o0, 'size': [round(b - a, 4) for a, b in zip(o0, o1)], 'inflate': 0.01, 'uv': uv})
        if cs: bb['cubes'] = cs
        bones.append(bb)
    return {'format_version': '1.12.0', 'minecraft:geometry': [{
        'description': {'identifier': 'geometry.aic.nini', 'texture_width': tw, 'texture_height': th,
                        'visible_bounds_width': 3, 'visible_bounds_height': 3, 'visible_bounds_offset': [0, 1.25, 0]},
        'bones': bones}]}

if __name__ == '__main__':
    import pickle, time; t = time.time()
    cubes = build()
    print('boxes', len(BOX), 'with faces', sum(1 for c in cubes if c['faces']), 'time', round(time.time() - t, 1))
    from collections import Counter; print(Counter(c['bone'] for c in cubes))
    for size in (512, 1024):
        try: tex, used = pack(cubes, size); break
        except RuntimeError: continue
    print('texture', size, 'rows used', used)
    pickle.dump((cubes, tex), open('/home/claude/work/nini.pkl', 'wb'))
