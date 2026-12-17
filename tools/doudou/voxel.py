"""Build 豆豆大王 straight from the three-view reference picture (front / side / back).

Shape: for every horizontal slice, the front silhouette gives the x extent and the side silhouette
the z extent (the character's right half is cut in front of the cape, which only hangs on the left).
Colour: every visible face takes its colours from the view that looks at it, so from the front the
model looks like the picture itself. Slices are merged into boxes; each box face that can be seen
gets its own patch in the texture (per-face UV).

Model space: Bedrock geometry pixels, front = -z, character's right = -x, feet at y = 0.
"""
import colorsys, json, math
import numpy as np
from PIL import Image
from scipy import ndimage as nd

import os
REF = os.path.join(os.path.dirname(__file__), 'ref', 'three_view.png')
HEIGHT = 32.0          # model height (px) from boot sole to sprout tip
VOX = 1 / 3            # voxel size in model px
T = 2                  # texels per voxel side
FLOOR, TOP = 928, 16   # picture rows of sole / sprout tip
PANELS = dict(front=(60, 560, 319.5), side=(560, 1000, 731.0), back=(1000, 1480, 1213.5))
S = HEIGHT / (FLOOR - TOP)  # model px per picture px

# rows in the picture where parts start/end
ROW_NECK, ROW_SPROUT, ROW_WAIST, ROW_HEM = 342, 84, 522, 786
ROW_CAPE0, ROW_CAPE1 = 365, 792
ROW_HAIR0 = 172        # circlet bottom: hair below this swings
HAIR_BACK_Z = 3.0      # behind this (model z) = back hair
HAIR_SIDE_X = 4.6      # outside this = side locks

img = np.array(Image.open(REF).convert('RGB')).astype(np.float32)
bgc = np.array([252, 234, 228], np.float32)
dist = np.sqrt(((img - bgc) ** 2).sum(-1))
mask = nd.binary_fill_holes(nd.binary_closing(dist > 22, iterations=2))
mask[FLOOR + 1:] = False
# the soft ground shadow under the boots is not part of the figure
_hls = np.apply_along_axis(lambda p: colorsys.rgb_to_hls(*(p / 255)), -1, img[870:FLOOR + 1])
_shadow = (_hls[..., 1] > 0.68) & (_hls[..., 2] < 0.75) & ((_hls[..., 0] < 0.07) | (_hls[..., 0] > 0.9))
mask[870:FLOOR + 1] &= ~_shadow
mask[870:FLOOR + 1] = nd.binary_opening(mask[870:FLOOR + 1], iterations=2)

def panel(name):
    a, b, c = PANELS[name]
    m = mask[:, a:b].copy()
    lab, n = nd.label(m)
    sizes = nd.sum(m, lab, range(1, n + 1))
    m = lab == (1 + int(np.argmax(sizes)))
    sub = img[:, a:b].copy()
    # background -> nearest figure colour, so samples at the edges never pick up the backdrop
    inner = nd.binary_erosion(m, iterations=2)
    _, (iy, ix) = nd.distance_transform_edt(~inner, return_indices=True)
    fill = sub[iy, ix]
    fill = np.stack([nd.gaussian_filter(fill[..., k], 1.3) for k in range(3)], -1)
    return m, fill, c - a

M, F, CX = {}, {}, {}
for k in PANELS:
    M[k], F[k], CX[k] = panel(k)

# Even out the side outline from row to row (below the sprout): fewer little ledges that show up as
# light stripes when the model is seen from an angle.
def _smooth_side(m, r0, r1, win=45, q=1.0, view='side', flat_front=False):
    rows = range(r0, r1)
    fr = np.array([np.nonzero(m[r])[0].min() if m[r].any() else -1 for r in rows], float)
    bk = np.array([np.nonzero(m[r])[0].max() if m[r].any() else -1 for r in rows], float)
    ok = fr >= 0
    fr2 = nd.median_filter(fr, win); bk2 = nd.median_filter(bk, win)
    if flat_front: fr2[ok] = np.percentile(fr2[ok], 10)  # one flat face, no ledges across it
    # snap to whole model pixels around the body centre: big flat faces instead of thin steps
    step = q / S; c0 = CX[view]
    fr2 = c0 + np.floor((fr2 - c0) / step) * step
    bk2 = c0 + np.ceil((bk2 - c0) / step) * step
    for n, r in enumerate(rows):
        if ok[n]:
            m[r] = False; m[r, int(fr2[n]):int(bk2[n]) + 1] = True
_smooth_side(M['side'], ROW_SPROUT + 6, ROW_NECK, flat_front=True)
_smooth_side(M['side'], ROW_NECK, FLOOR - 140)
_smooth_side(M['front'], ROW_SPROUT + 6, ROW_NECK, win=31, view='front')  # hair outline: whole-pixel steps
_smooth_side(M['front'], ROW_NECK, FLOOR - 140, win=21, q=1 / 3, view='front')  # robe outline: steadier

HAIR_KX = float(os.environ.get('HAIR_KX', 1))  # <1 squeezes the hair sideways (face stays the same)
HAIR_KZ = float(os.environ.get('HAIR_KZ', 1))  # <1 squeezes the hair front-to-back (behind the face)
FACE_HALF = 3.6
_front_col = {r: (np.nonzero(M['side'][r])[0].min() if M['side'][r].any() else 0) for r in range(M['side'].shape[0])}

def warp(view, u, y):
    """model coordinate -> coordinate in the picture (undo the hair squeeze on head rows)"""
    r = int(round(row_of(y)))
    if r >= ROW_NECK + 12: return u
    if view == 'side':
        zf = (_front_col.get(r, 0) - CX['side']) * S
        return zf + (u - zf) / HAIR_KZ if u > zf else u
    a = abs(u)
    return math.copysign(FACE_HALF + (a - FACE_HALF) / HAIR_KX, u) if a > FACE_HALF else u

def col_of(view, u, y=None):  # model coordinate (x for front/back, z for side) -> picture column in the panel
    if y is not None: u = warp(view, u, y)
    return CX[view] + u / S

def row_of(y):
    return FLOOR - y / S

def sample(view, u, y):
    c = np.clip(col_of(view, u, y), 0, F[view].shape[1] - 1.001)
    r = np.clip(row_of(y), 0, F[view].shape[0] - 1.001)
    c0, r0 = int(c), int(r); fc, fr = c - c0, r - r0
    f = F[view]
    v = (f[r0, c0] * (1 - fc) * (1 - fr) + f[r0, c0 + 1] * fc * (1 - fr)
         + f[r0 + 1, c0] * (1 - fc) * fr + f[r0 + 1, c0 + 1] * fc * fr)
    return v

def _hairish(p):
    h, s_, v = colorsys.rgb_to_hsv(*(np.asarray(p, float) / 255))
    return 0.02 < h < 0.13 and s_ > 0.55 and v > 0.78

# for every side-view pixel: nearest hair pixel (used where the side picture shows the face profile
# but the model's side wall is really hair)
_side = img[:, PANELS['side'][0]:PANELS['side'][1]]
_hh = np.apply_along_axis(lambda p: _hairish(p), -1, _side[:ROW_NECK + 20])
_hh = nd.binary_erosion(_hh, iterations=3)
_, (_hy, _hx) = nd.distance_transform_edt(~_hh, return_indices=True)
_side_soft = np.stack([nd.gaussian_filter(_side[..., k], 0.8) for k in range(3)], -1)

SKIN = np.array([252, 224, 208], np.float32)

def _skinish(p):
    h, s_, v = colorsys.rgb_to_hsv(*(np.asarray(p, float) / 255))
    return v > 0.85 and s_ < 0.4

def side_sample(z, y, x=None):
    c = sample('side', z, y)
    r = int(round(row_of(y)))
    if x is not None and ROW_SPROUT < r < ROW_NECK + 15 and not _hairish(c):
        # front edge of the side wall: keep the face profile (cheek), but no second eye
        pass  # the side of the head is all hair (the face profile looked like a stuck-on patch)
    if x is not None and row_of(y) < ROW_NECK + 15 and not _hairish(c):
        if abs(x) > 3.6 or _hairish(sample('front', x, y)):
            r = int(np.clip(round(row_of(y)), 0, _hh.shape[0] - 1)); cc = int(np.clip(round(col_of('side', z, y)), 0, _hh.shape[1] - 1))
            return _side_soft[_hy[r, cc], _hx[r, cc]]
    return c

def inside(view, u, y):
    c, r = int(round(col_of(view, u, y))), int(round(row_of(y)))
    m = M[view]
    return 0 <= r < m.shape[0] and 0 <= c < m.shape[1] and m[r, c]

# --- where the cape begins on the side view (first orange pixel behind the body), per picture row
def is_orange(p):
    h, l, s = colorsys.rgb_to_hls(*(p / 255))
    return h < 0.075 and s > 0.45 and l < 0.78
zc_row = {}
side_img, (sa, sb, scx) = img[:, PANELS['side'][0]:PANELS['side'][1]], PANELS['side']
for r in range(ROW_CAPE0, ROW_CAPE1 + 1):
    found = None
    for c in range(int(scx - sa) + 8, sb - sa):
        if is_orange(side_img[r, c]):
            found = c; break
    zc_row[r] = found
vals = np.array([zc_row[r] if zc_row[r] is not None else np.nan for r in range(ROW_CAPE0, ROW_CAPE1 + 1)])
good = ~np.isnan(vals)
vals = np.interp(np.arange(len(vals)), np.nonzero(good)[0], vals[good])
vals = nd.median_filter(vals, 15)
def cape_z(y):  # model z where the cape starts, or None outside the cape rows
    r = int(round(row_of(y)))
    if r < ROW_CAPE0 or r > ROW_CAPE1: return None
    return (vals[r - ROW_CAPE0] - (scx - sa)) * S

# --- voxel grid
NY = int(round(HEIGHT / VOX))
xs = np.arange(-8, 8, VOX) + VOX / 2
zs = np.arange(-8, 8, VOX) + VOX / 2
NX, NZ = len(xs), len(zs)
occ = np.zeros((NY, NX, NZ), bool)
bone = np.full((NY, NX, NZ), '', object)
for j in range(NY):
    y = (j + 0.5) * VOX
    r = row_of(y)
    fx = np.array([inside('front', x, y) for x in xs])
    sz = np.array([inside('side', z, y) for z in zs])
    occ[j] = fx[:, None] & sz[None, :]
    czz = cape_z(y)
    for i, x in enumerate(xs):
        for k, z in enumerate(zs):
            if not occ[j, i, k]: continue
            if czz is not None and z > czz and x < 0:  # the cape only hangs on the left
                occ[j, i, k] = False; continue
            if r < ROW_SPROUT: b = 'sprout'
            elif r < ROW_NECK: b = 'head'
            elif r < ROW_WAIST: b = 'body'
            elif r < ROW_HEM: b = 'skirt'
            else: b = 'rightLeg' if x < 0 else 'leftLeg'
            bone[j, i, k] = b

# Moving parts are thin outer layers ("shells") over a body that stays whole, so nothing opens up
# into empty slices when they swing: under the cape and the hair there is more cape / hair.
# The cape and hair stay in one piece with the body: separate swinging layers of them came apart.

# keep only the biggest connected piece of each bone (drops stray specks)
for b in set(bone[occ]):
    m = occ & (bone == b)
    lab, n = nd.label(m)
    if n > 1:
        sizes = nd.sum(m, lab, range(1, n + 1)); keep = 1 + int(np.argmax(sizes))
        for q in range(1, n + 1):
            if q != keep and sizes[q - 1] < 6: occ[lab == q] = False

def boxes():
    """Greedy: per slice, rectangles of one bone; stack identical rectangles upward."""
    out = []
    used = np.zeros_like(occ)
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
                while j1 + 1 < NY and all(ok(j1 + 1, ii, kk) for ii in range(i, i1 + 1) for kk in range(k, k1 + 1)):
                    # stop if the slice above extends beyond this rectangle (keeps faces simple) - fine either way
                    j1 += 1
                used[j:j1 + 1, i:i1 + 1, k:k1 + 1] = True
                out.append((b, i, i1, j, j1, k, k1))
    return out

BOX = boxes()

def solid(j, i, k):
    return 0 <= j < NY and 0 <= i < NX and 0 <= k < NZ and occ[j, i, k]

LINING = np.array([250, 240, 222], np.float32)
PINK, PINK_D, PINK_L, GOLD = (np.array(c, np.float32) for c in ([247, 169, 196], [229, 121, 159], [255, 214, 229], [255, 225, 137]))

SHOW_SECRET = True

def secret(u, v, cu=2.0, cv=-3.7):
    """本王的小秘密"""
    if not SHOW_SECRET: return None
    dx, dy = (u - cu) / 0.3, (v - cv) / 0.3
    d = math.hypot(dx, dy)
    if d < 0.8: return GOLD
    for a in range(5):
        ang = a * 2 * math.pi / 5 + math.pi / 2
        px, py = math.cos(ang) * 1.8, math.sin(ang) * 1.8
        if math.hypot(dx - px, dy - py) < 1.25: return PINK if a % 2 else PINK_L
    # little heart below
    hx, hy = dx, dy + 5.5
    if (hx * hx + (hy * 1.1 - math.sqrt(abs(hx)) * 1.1) ** 2) < 3.2: return PINK_D
    return None

def face_texels(f, b, rng_cells):
    """Colour for one voxel-face cell texel. f: face name, (j,i,k) cell, (fu,fv) position in cell 0..1."""
    pass

def build():
    faces_out = []  # per box: dict face -> (w_tex, h_tex, rgba)
    for (b, i0, i1, j0, j1, k0, k1) in BOX:
        x0, x1 = xs[i0] - VOX / 2, xs[i1] + VOX / 2
        y0, y1 = j0 * VOX, (j1 + 1) * VOX
        z0, z1 = zs[k0] - VOX / 2, zs[k1] + VOX / 2
        fd = {}
        # face grids: list of (cells along image-u, cells along image-v), mapping to (j,i,k) and neighbour
        def make(face, nu, nv, cell, world):
            a = np.zeros((nv * T, nu * T, 4), np.uint8)
            any_vis = False
            for cu in range(nu):
                for cv in range(nv):
                    (jj, ii, kk), (nj, ni, nk) = cell(cu, cv)
                    nb = solid(nj, ni, nk)
                    if nb and bone[nj, ni, nk] == b: continue
                    any_vis = True
                    for tu in range(T):
                        for tv in range(T):
                            fu, fv = (cu + (tu + 0.5) / T) / nu, (cv + (tv + 0.5) / T) / nv
                            x, y, z = world(fu, fv)
                            col = colour(face, b, x, y, z, inner=nb, nbone=bone[nj, ni, nk] if nb else '')
                            a[cv * T + tv, cu * T + tu, :3] = np.clip(col, 0, 255)
                            a[cv * T + tv, cu * T + tu, 3] = 255
            if any_vis: fd[face] = a
        ni_, nj_, nk_ = i1 - i0 + 1, j1 - j0 + 1, k1 - k0 + 1
        L = lambda a0, a1, t: a0 + (a1 - a0) * t
        # front (-z): u -> +x, v -> down
        make('north', ni_, nj_, lambda cu, cv: ((j1 - cv, i0 + cu, k0), (j1 - cv, i0 + cu, k0 - 1)),
             lambda fu, fv: (L(x0, x1, fu), L(y1, y0, fv), z0))
        # back (+z): u -> -x
        make('south', ni_, nj_, lambda cu, cv: ((j1 - cv, i1 - cu, k1), (j1 - cv, i1 - cu, k1 + 1)),
             lambda fu, fv: (L(x1, x0, fu), L(y1, y0, fv), z1))
        # character's right side (-x): u -> -z (image left = back)
        make('east', nk_, nj_, lambda cu, cv: ((j1 - cv, i0, k1 - cu), (j1 - cv, i0 - 1, k1 - cu)),
             lambda fu, fv: (x0, L(y1, y0, fv), L(z1, z0, fu)))
        # character's left side (+x): u -> +z (image left = front)
        make('west', nk_, nj_, lambda cu, cv: ((j1 - cv, i1, k0 + cu), (j1 - cv, i1 + 1, k0 + cu)),
             lambda fu, fv: (x1, L(y1, y0, fv), L(z0, z1, fu)))
        # top: u -> +x, v -> toward front (row 0 = back)
        make('up', ni_, nk_, lambda cu, cv: ((j1, i0 + cu, k1 - cv), (j1 + 1, i0 + cu, k1 - cv)),
             lambda fu, fv: (L(x0, x1, fu), y1, L(z1, z0, fv)))
        make('down', ni_, nk_, lambda cu, cv: ((j0, i0 + cu, k0 + cv), (j0 - 1, i0 + cu, k0 + cv)),
             lambda fu, fv: (L(x0, x1, fu), y0, L(z0, z1, fv)))
        faces_out.append(dict(bone=b, origin=[x0, y0, z0], size=[x1 - x0, y1 - y0, z1 - z0], faces=fd))
    return faces_out

SHELLS = {'cape', 'hairBack', 'hairLeft', 'hairRight'}

def colour(face, b, x, y, z, inner, nbone):
    if inner:  # touches another part: only seen when parts move
        if b in SHELLS or nbone in SHELLS:  # under a lifted layer: the same cloth / hair, in shadow
            return colour(face, b, x, y, z, False, '') * 0.8
        base = sample('front', x, y) if face in ('north', 'up', 'down') else side_sample(z, y, x)
        return base * 0.72
    if face == 'down' and b == 'skirt':
        sc = secret(x, z)
        if sc is not None: return sc
    if face == 'north': return sample('front', x, y)
    if face == 'south': return sample('back', x, y)
    if face in ('east', 'west'): return side_sample(z, y, x)
    if face == 'up':
        r = int(round(row_of(y - VOX / 2)))
        if (col_of('side', z, y - VOX / 2) - _front_col.get(r, 0)) * S < 1.0:  # ledge on the front: continue the front picture
            return sample('front', x, y - VOX / 2) * 0.97
        return side_sample(z, y - VOX / 2, x) * 0.76
    return (sample("front", x, y) * 0.5 + side_sample(z, y, x) * 0.5) * 0.92  # undersides: the game already shades them, so not much darker (looked like cuts from below)

PIVOTS = {
    'waist': [0, row_of(ROW_WAIST) * 0 + (FLOOR - ROW_WAIST) * S, 0],
}

def pack(cubes, size=512):
    rects = []
    for ci, c in enumerate(cubes):
        for f, a in c['faces'].items():
            rects.append((a.shape[0], a.shape[1], ci, f))
    rects.sort(key=lambda r: -r[0])
    tex = np.zeros((size, size, 4), np.uint8)
    x = y = shelf = 0
    for h, w, ci, f in rects:
        if x + w > size: x, y, shelf = 0, y + shelf, 0
        if y + h > size: raise RuntimeError('texture full')
        tex[y:y + h, x:x + w] = cubes[ci]['faces'][f]
        cubes[ci].setdefault('uv', {})[f] = (x, y, w, h)
        x += w; shelf = max(shelf, h)
    return tex, y + shelf

def bones_def():
    y = lambda r: (FLOOR - r) * S
    czt = cape_z((FLOOR - ROW_CAPE0 - 4) * S) or 3.0
    return [
        ('waist', None, [0, y(ROW_WAIST), 0]),
        ('body', 'waist', [0, y(ROW_WAIST), 0]),
        ('head', 'body', [0, y(ROW_NECK), 0]),
        ('hairBack', 'head', [0, y(ROW_HAIR0), HAIR_BACK_Z]),
        ('hairRight', 'head', [-HAIR_SIDE_X, y(ROW_HAIR0), 0]),
        ('hairLeft', 'head', [HAIR_SIDE_X, y(ROW_HAIR0), 0]),
        ('sprout', 'head', [0, y(ROW_SPROUT), 0]),
        ('cape', 'body', [0, y(ROW_CAPE0), round(czt, 3)]),
        ('skirt', 'body', [0, y(ROW_WAIST), 0]),
        ('rightLeg', 'body', [-1.6, y(ROW_HEM), 0]),
        ('leftLeg', 'body', [1.6, y(ROW_HEM), 0]),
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
        'description': {'identifier': 'geometry.aic.doudou', 'texture_width': tw, 'texture_height': th,
                        'visible_bounds_width': 3, 'visible_bounds_height': 3, 'visible_bounds_offset': [0, 1.25, 0]},
        'bones': bones}]}

if __name__ == '__main__':
    import sys, time; t = time.time()
    SHOW_SECRET = '--no-secret' not in sys.argv
    cubes = build()
    print('boxes', len(BOX), 'with faces', sum(1 for c in cubes if c['faces']), 'time', round(time.time() - t, 1))
    tex, used = pack(cubes, 512)
    print('texture rows used', used)
    import pickle
    pickle.dump((cubes, tex), open('/home/claude/work/vox.pkl', 'wb'))
