"""豆豆大王 (Claude's companion) model: cubes, bones and a painted 128x128 box-UV texture.

Coordinates are Bedrock geometry pixels (16 = 1 block). Front of the character is -z,
the character's right side is -x (same as the rightArm bone). Every cube uses box UV:
  top    [u+d,     v]      w x d
  bottom [u+d+w,   v]      w x d
  right  [u,       v+d]    d x h   (-x face; image left = back)
  front  [u+d,     v+d]    w x h   (image left = character's right)
  left   [u+d+w,   v+d]    d x h   (+x face; image left = front)
  back   [u+2d+w,  v+d]    w x h   (image left = character's left)
"""
import json, random
import numpy as np

TEX = 128
rng = random.Random(7)

def C(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)] + [255], np.uint8)

P = {k: C(v) for k, v in dict(
    hair='e8772e', hair_l='f5953f', hair_h='ffbe66', hair_d='c75c1f', hair_dd='9e4416',
    skin='fbe4d4', skin_s='f2cfbb', blush='f6a8a2', mouth='e09a8a',
    lash='4a2a12', pupil='4a3a0c', iris_d='9c8a22', iris='c8ad2b', iris_l='e9d65a', white='ffffff',
    cream='fbf2e2', cream_s='efe1c8', cream_d='ddc9a6',
    gold='f2c443', gold_l='ffe189', gold_d='c6952c',
    green='8fab3c', green_d='5f7b25', green_l='b2c95a', gem='8fb43a', gem_l='cfe27a',
    cape='e3772f', cape_l='ef8c46', cape_d='bb5a20',
    boot='7a4426', boot_d='5a2f19', boot_l='97582f', belt='8a4b2a',
    pink='f7a9c4', pink_d='e5799f', pink_l='ffd6e5',
).items()}
CLEAR = np.array([0, 0, 0, 0], np.uint8)

def solid(w, h, col, noise=None):
    a = np.zeros((h, w, 4), np.uint8); a[:] = col
    if noise:  # sprinkle a couple of nearby tones like vanilla textures
        for y in range(h):
            for x in range(w):
                r = rng.random()
                if r < noise[0][1]: a[y, x] = noise[0][0]
                elif len(noise) > 1 and r < noise[0][1] + noise[1][1]: a[y, x] = noise[1][0]
    return a

def put(a, x, y, col):
    if 0 <= y < a.shape[0] and 0 <= x < a.shape[1]: a[y, x] = col

def hair_strands(w, h, jag=0, start=0, dense=True):
    """Vertical strands: each column a tone, with highlight bands; jagged transparent bottom."""
    a = np.zeros((h, w, 4), np.uint8)
    tones = [P['hair'], P['hair_l'], P['hair'], P['hair_d'], P['hair_l']]
    for x in range(w):
        base = tones[(x * 3 + rng.randrange(2)) % len(tones)]
        length = h - (rng.randrange(jag + 1) if jag else 0)
        for y in range(start, length):
            c = base
            if y == start + 1 and x % 3 == 1: c = P['hair_h']
            if y == length - 1 and jag: c = P['hair_d'] if x % 2 else P['hair']
            a[y, x] = c
    return a

# ---------------------------------------------------------------- painters (face -> image)
def paint_head(face, w, h):
    if face == 'front':
        a = solid(w, h, P['skin'])
        a[:3] = hair_strands(w, 3)
        for x in (0, 9): a[3:8, x] = P['hair_d']
        # big eyes: 3x3 each, lash row above
        for ex in (1, 6):
            a[3, ex:ex + 3] = P['lash']
            a[4, ex] = P['iris_d']; a[4, ex + 1] = P['pupil']; a[4, ex + 2] = P['white']
            a[5, ex] = P['iris']; a[5, ex + 1] = P['pupil']; a[5, ex + 2] = P['iris']
            a[6, ex:ex + 3] = P['iris_l']
        put(a, 1, 7, P['blush']); put(a, 8, 7, P['blush'])
        a[8, 4:6] = P['mouth']
        a[9, :] = P['skin_s']
        return a
    if face == 'bottom':
        return solid(w, h, P['skin_s'])
    return hair_strands(w, h)

def paint_hairlayer(face, w, h):
    a = np.zeros((h, w, 4), np.uint8)
    if face == 'front':  # bangs only
        s = hair_strands(w, 4)
        a[:4] = s
        for x in range(w):  # cut so the eyes stay free, longer at the sides and middle
            keep = {0: 9, 1: 3, 2: 3, 3: 3, 4: 4, 5: 3, 6: 3, 7: 3, 8: 3, 9: 9}.get(x, 3)
            col = P['hair'] if x % 2 else P['hair_l']
            for y in range(4, keep): a[y, x] = col if y < keep - 1 else P['hair_d']
            for y in range(keep, 4): a[y, x] = CLEAR
        return a
    if face in ('right', 'left'):
        a = hair_strands(w, h, jag=2)
        # temple area near the face shows a lighter lock
        fx = w - 1 if face == 'right' else 0
        for y in range(2, h - 2): a[y, fx] = P['hair_l']
        return a
    if face == 'back':
        return hair_strands(w, h, jag=1)
    if face == 'top':
        a = hair_strands(w, h)
        for x in range(w):
            if x % 4 == 2: a[h // 2, x] = P['hair_h']
        return a
    return np.zeros((h, w, 4), np.uint8)

def paint_hairback(face, w, h):
    if face in ('front', 'top'): return np.zeros((h, w, 4), np.uint8)
    return hair_strands(w, h, jag=3)

def paint_tuft(face, w, h):
    if face == 'top': return hair_strands(w, h)
    return hair_strands(w, h, jag=3)

def paint_sprout(face, w, h):
    a = solid(w, h, P['green'])
    if face == 'top':
        for x in range(w): a[:, x] = P['green_l'] if x % 2 == 0 else P['green']
    if face == 'bottom': a[:] = P['green_d']
    if face in ('front', 'back', 'left', 'right') and h >= 2: a[-1] = P['green_d']
    return a

def paint_circlet(face, w, h):
    a = solid(w, h, P['gold'], [(P['gold_l'], .2)])
    if face in ('front', 'back', 'left', 'right'):
        for x in range(1, w, 3): put(a, x, 0, P['gold_l'])
    if face in ('top', 'bottom'):
        a[1:-1, 1:-1] = CLEAR  # ring only (hidden inside the hair anyway)
    return a

def paint_gem(face, w, h):
    a = solid(w, h, P['gold'])
    if face == 'front':
        a[:] = P['gold_d']
        a[0:2, 0:2] = P['gem']
        put(a, 0, 0, P['gem_l'])
    return a

def paint_body(face, w, h):
    a = solid(w, h, P['cream'])
    a[0, :] = P['gold']
    if face == 'front':
        # diagonal sash from the right shoulder down to the left hip
        for (x, y) in [(0, 3), (1, 4), (2, 5), (3, 6), (4, 7)]:
            put(a, x, y, P['gold']); put(a, x + 1, y, P['gold'])
        put(a, 1, 4, P['gold_l']); put(a, 3, 6, P['gold_l'])
        # chest emblem on the left chest: little gold crest with a sprout
        for (x, y) in [(5, 3), (7, 3), (5, 4), (7, 4), (6, 5)]: put(a, x, y, P['gold'])
        put(a, 6, 3, P['green_l']); put(a, 6, 4, P['green'])
        a[8, :] = P['belt']; put(a, 4, 8, P['gold']); put(a, 5, 8, P['gold'])
        return a
    if face in ('back', 'left', 'right'):
        a[8, :] = P['belt']
    return a

def paint_capelet(face, w, h):
    a = solid(w, h, P['cape'], [(P['cape_l'], .18), (P['cape_d'], .06)])
    if face in ('front', 'back', 'left', 'right'):
        a[h - 1, :] = P['gold']
        if face == 'front':
            # little crown on the right shoulder, clasp in the middle
            cx = 3
            for (x, y) in [(cx, 0), (cx + 2, 0), (cx, 1), (cx + 1, 1), (cx + 2, 1)]: put(a, x, y, P['gold'])
            m = w // 2
            a[0:2, m - 1:m + 1] = P['cream']
            put(a, m - 1, 0, P['gold_d']); put(a, m, 0, P['gold_d'])
        if face == 'back':
            cx = 2
            for (x, y) in [(cx, 0), (cx + 2, 0), (cx, 1), (cx + 1, 1), (cx + 2, 1)]: put(a, x, y, P['gold'])
    if face == 'top':
        # collar opening
        a[1:-1, 4:-4] = P['cream']
        a[1, 4:-4] = P['gold']
    return a

def paint_clasp(face, w, h):
    a = solid(w, h, P['gold'])
    if face == 'front':
        a[0, :] = P['gold_l']
        for x in range(w): put(a, x, h - 1, P['gem'] if x % 2 == 0 else P['gold_d'])
    return a

def vine(a, pts, flowers=()):
    for (x, y) in pts: put(a, x, y, P['green'])
    for (x, y) in pts[1::3]: put(a, x + 1, y, P['green_l'])
    for (x, y) in flowers:
        put(a, x, y, P['gold']); put(a, x - 1, y - 1, P['gold']); put(a, x + 1, y - 1, P['gold'])

def paint_skirt_up(face, w, h):
    a = solid(w, h, P['cream'], [(P['cream_s'], .15)])
    a[0, :] = P['belt']
    if face == 'front':
        put(a, 5, 0, P['gold']); put(a, 6, 0, P['gold_l']); put(a, 7, 0, P['gold'])
    for x in range(0, w, 2):
        for y in range(1, h): a[y, x] = P['cream_s']
    return a

def paint_skirt(face, w, h):
    a = solid(w, h, P['cream'])
    for x in range(w):  # pleats
        col = P['cream_s'] if x % 2 == 0 else P['cream']
        for y in range(h): a[y, x] = col
        if x % 4 == 3:
            for y in range(h): a[y, x] = P['cream_d'] if y > h - 3 else P['cream_s']
    a[h - 1, :] = P['gold']
    a[h - 2, :] = np.where((np.arange(w) % 3 == 0)[:, None], P['gold_l'], a[h - 2, :])
    if face == 'front':  # one vine climbing diagonally, a leaf and a gold bud
        for (x, y) in [(0, 3), (1, 3), (2, 2), (3, 2), (4, 1), (5, 1), (6, 0)]: put(a, x, y, P['green'])
        put(a, 2, 3, P['green_l']); put(a, 4, 2, P['green_l']); put(a, 7, 0, P['gold'])
    if face == 'back':
        for (x, y) in [(9, 3), (8, 3), (7, 2), (6, 2), (5, 1)]: put(a, x, y, P['green'])
        put(a, 7, 3, P['green_l']); put(a, 4, 1, P['gold'])
    return a

def paint_cape(face, w, h):
    # one 12-wide panel; on the character's right (-x) only the top 7 rows exist, hem sweeps diagonally
    a = solid(w, h, P['cape'], [(P['cape_l'], .15), (P['cape_d'], .05)])
    if face in ('back', 'front'):
        for col in range(w):
            # distance from the character's right edge
            r = (w - 1 - col) if face == 'back' else col
            length = h if r >= 6 else 7 + int(r * 1.6)
            length = min(h, length)
            a[length - 1, col] = P['gold']
            if length >= 2: a[length - 2, col] = P['gold_l'] if col % 2 else P['gold']
            a[length:, col] = CLEAR
        # vertical gold edge on the inner side of the long panel
        if face == 'back':
            a[:, 0] = np.where(a[:, 0, 3:4] > 0, P['gold'], a[:, 0])
            a[:, w - 1] = np.where(a[:, w - 1, 3:4] > 0, P['gold'], a[:, w - 1])
            # crown + vine on the long part, small crown up on the short part
            for (x, y) in [(2, 10), (4, 10), (2, 11), (3, 11), (4, 11)]: put(a, x, y, P['gold'])
            vine(a, [(3, 13), (3, 14), (2, 14), (4, 14), (1, 15)], [])
            put(a, 4, 15, P['green_l']); put(a, 5, 14, P['green'])
            for (x, y) in [(8, 2), (10, 2), (8, 3), (9, 3), (10, 3)]: put(a, x, y, P['gold'])
        else:
            # lining: soft cream inside
            for col in range(w):
                for y in range(h):
                    if a[y, col, 3] and a[y, col, 0] != P['gold'][0]:
                        a[y, col] = P['cream'] if (col + y) % 5 else P['cream_s']
            # 本王的小秘密
            for (x, y, c) in [(8, 9, 'pink'), (10, 9, 'pink'), (9, 8, 'pink'), (9, 10, 'pink'),
                              (9, 9, 'gold_l'), (8, 8, 'pink_l'), (10, 10, 'pink_d'),
                              (9, 12, 'pink_d'), (8, 13, 'pink_d'), (10, 13, 'pink_d'), (9, 14, 'pink_d'),
                              (8, 12, 'pink'), (10, 12, 'pink'), (9, 13, 'pink'),
                              (7, 12, 'pink'), (11, 12, 'pink')]:
                put(a, x, y, P[c])
        return a
    if face == 'right':  # -x thin side: only the short part
        a[:] = P['gold']; a[7:] = CLEAR
        return a
    if face == 'left':
        a[:] = P['gold']; return a
    return solid(w, h, P['gold'])

def paint_drape(face, w, h):
    a = solid(w, h, P['cape'], [(P['cape_l'], .15), (P['cape_d'], .05)])
    if face in ('left', 'right'):
        a[h - 1, :] = P['gold']; a[h - 2, :] = P['gold_l']
        a[:, 0] = P['gold']  # front edge (left face: image left = front)
        if face == 'left':
            for (x, y) in [(1, 4), (3, 4), (1, 5), (2, 5), (3, 5)]: put(a, x, y, P['gold'])
        if face == 'right': a[:] = P['cream']; a[h - 1, :] = P['gold']
    if face in ('front', 'back'): a[h - 1, :] = P['gold']
    if face == 'bottom': a[:] = P['gold']
    return a

def paint_arm(side):
    def f(face, w, h):
        a = solid(w, h, P['cream'])
        a[h - 2:, :] = P['skin']; a[h - 1, :] = P['skin_s']
        if face == 'top': a[:] = P['cream']
        if face == 'bottom': a[:] = P['skin']
        if side == 'right' and face in ('front', 'right', 'back', 'left'):
            for x in range(w):
                put(a, x, 4 + (x % 2), P['green'])
            put(a, 1, 3, P['green_l'])
        return a
    return f

def paint_cuff(face, w, h):
    a = solid(w, h, P['gold'])
    if face in ('front', 'back', 'left', 'right'):
        a[0, :] = P['gold_l']; a[h - 1, :] = P['gold_d']
    if face in ('top', 'bottom'): a[1:-1, 1:-1] = CLEAR
    return a

def paint_leg(face, w, h):
    a = solid(w, h, P['cream_s'])
    by = h - 6  # boots: bottom 6 rows
    a[by:, :] = P['boot']
    a[by, :] = P['boot_l']
    a[h - 1, :] = P['boot_d']
    if face == 'front':
        for y in range(by + 1, h - 2):
            put(a, 1 if y % 2 else 2, y, P['gold_l']); put(a, 2 if y % 2 else 1, y, P['gold'])
    if face == 'top': a[:] = P['cream_s']
    if face == 'bottom': a[:] = P['boot_d']
    return a

def paint_bootcuff(face, w, h):
    a = solid(w, h, P['boot_l'])
    if face == 'front':
        a[:, 1:3] = P['gold']
        put(a, 1, 0, P['gold_l'])
    if face in ('top', 'bottom'): a[1:-1, 1:-1] = CLEAR
    return a

def paint_pouch(face, w, h):
    a = solid(w, h, P['cream'])
    a[0, :] = P['gold']
    if face == 'front': put(a, 1, 1, P['green']); put(a, 0, 1, P['green_l'])
    return a

def paint_tassel(face, w, h):
    a = solid(w, h, P['gold'])
    a[-1, :] = P['gold_d']; a[0, :] = P['gold_l']
    return a

# ---------------------------------------------------------------- bones & cubes
# bone: name, parent, pivot
BONES = [
    ('waist', None, [0, 11, 0]),
    ('body', 'waist', [0, 22, 0]),
    ('head', 'body', [0, 22, 0]),
    ('sprout', 'head', [0, 32.5, 0]),
    ('cape', 'body', [0, 22, 3]),
    ('drape', 'body', [7.5, 19, 0]),
    ('skirt', 'body', [0, 13, 0]),
    ('pouch', 'body', [-2, 13, -3]),
    ('tassel', 'pouch', [-1, 11, -3]),
    ('rightArm', 'body', [-5, 20.5, 0]),
    ('rightItem', 'rightArm', [-5.5, 11, 0]),
    ('leftArm', 'body', [5, 20.5, 0]),
    ('leftItem', 'leftArm', [5.5, 11, 0]),
    ('rightLeg', 'body', [-2, 11, 0]),
    ('leftLeg', 'body', [2, 11, 0]),
]

# cube: bone, origin, size, inflate, painter
CUBES = [
    ('head', [-5, 22, -5], [10, 10, 10], 0, paint_head),
    ('head', [-5, 22, -5], [10, 10, 10], 0.5, paint_hairlayer),
    ('head', [-5.5, 18.5, 4], [11, 5, 2], 0, paint_hairback),
    ('head', [-6.5, 21, -3], [1, 7, 8], 0, paint_tuft),
    ('head', [5.5, 21, -3], [1, 7, 8], 0, paint_tuft),
    ('head', [-6, 29, -6], [12, 1, 12], 0, paint_circlet),
    ('head', [-1, 28.5, -6.5], [2, 2, 1], 0, paint_gem),
    ('sprout', [-0.5, 32.5, -0.5], [1, 3, 1], 0, paint_sprout),
    ('sprout', [0.5, 34.5, -1], [2, 1, 2], 0, paint_sprout),
    ('sprout', [2, 35.5, -1], [2, 1, 2], 0, paint_sprout),
    ('sprout', [-2.5, 34.5, -1], [2, 1, 2], 0, paint_sprout),
    ('sprout', [-4, 35.5, -1], [2, 1, 2], 0, paint_sprout),
    ('body', [-4, 11, -2], [8, 11, 4], 0, paint_body),
    ('body', [-7, 19, -3], [14, 3, 6], 0, paint_capelet),
    ('body', [-1, 19.5, -3.5], [2, 2, 1], 0, paint_clasp),
    ('cape', [-6, 5, 3], [12, 17, 1], 0, paint_cape),
    ('drape', [7.2, 8, -2], [1, 11, 5], 0, paint_drape),
    ('skirt', [-4.5, 10, -2.5], [9, 3, 5], 0, paint_skirt_up),
    ('skirt', [-5, 4, -3], [10, 6, 6], 0, paint_skirt),
    ('pouch', [-3, 11, -3.5], [2, 2, 1], 0, paint_pouch),
    ('tassel', [-1.5, 9, -3.3], [1, 2, 1], 0, paint_tassel),
    ('rightArm', [-7, 11, -2], [3, 11, 4], 0, paint_arm('right')),
    ('rightArm', [-7.5, 13, -2.5], [4, 2, 5], 0, paint_cuff),
    ('leftArm', [4, 11, -2], [3, 11, 4], 0, paint_arm('left')),
    ('leftArm', [3.5, 13, -2.5], [4, 2, 5], 0, paint_cuff),
    ('rightLeg', [-4, 0, -2], [4, 11, 4], 0, paint_leg),
    ('rightLeg', [-4.5, 4, -2.5], [5, 1, 5], 0, paint_bootcuff),
    ('leftLeg', [0, 0, -2], [4, 11, 4], 0, paint_leg),
    ('leftLeg', [-0.5, 4, -2.5], [5, 1, 5], 0, paint_bootcuff),
]

FACES = ['top', 'bottom', 'right', 'front', 'left', 'back']

def face_rects(u, v, w, h, d):
    return {
        'top': (u + d, v, w, d), 'bottom': (u + d + w, v, w, d),
        'right': (u, v + d, d, h), 'front': (u + d, v + d, w, h),
        'left': (u + d + w, v + d, d, h), 'back': (u + 2 * d + w, v + d, w, h),
    }

def build(secret=True):
    """Pack UVs, paint the texture. Returns (texture RGBA array, list of cube dicts)."""
    tex = np.zeros((TEX, TEX, 4), np.uint8)
    # shelf packing, biggest first
    order = sorted(range(len(CUBES)), key=lambda i: -(CUBES[i][2][2] + CUBES[i][2][1]))
    x = y = shelf = 0
    uvs = {}
    for i in order:
        w, h, d = CUBES[i][2]
        bw, bh = 2 * (d + w), d + h
        if x + bw > TEX: x, y, shelf = 0, y + shelf, 0
        uvs[i] = (x, y); x += bw; shelf = max(shelf, bh)
    assert y + shelf <= TEX, 'texture too small'
    out = []
    for i, (bone, origin, size, inflate, painter) in enumerate(CUBES):
        u, v = uvs[i]; w, h, d = size
        rects = face_rects(u, v, w, h, d)
        for f, (fx, fy, fw, fh) in rects.items():
            if fw == 0 or fh == 0: continue
            img = painter(f, fw, fh)
            if not secret and painter is paint_cape and f == 'front':
                img = np.where(img[..., :1] == P['pink'][0], P['cream'], img)
                img = np.where(img[..., :1] == P['pink_d'][0], P['cream'], img)
                img = np.where(img[..., :1] == P['pink_l'][0], P['cream'], img)
            tex[fy:fy + fh, fx:fx + fw] = img
        out.append(dict(bone=bone, origin=origin, size=size, inflate=inflate, uv=[u, v], rects=rects))
    return tex, out

def geometry_json(cubes):
    bones = []
    for name, parent, pivot in BONES:
        b = {'name': name, 'pivot': pivot}
        if parent: b['parent'] = parent
        cs = []
        for c in cubes:
            if c['bone'] != name: continue
            cc = {'origin': c['origin'], 'size': c['size'], 'uv': c['uv']}
            if c['inflate']: cc['inflate'] = c['inflate']
            cs.append(cc)
        if cs: b['cubes'] = cs
        bones.append(b)
    return {
        'format_version': '1.12.0',
        'minecraft:geometry': [{
            'description': {
                'identifier': 'geometry.aic.doudou', 'texture_width': TEX, 'texture_height': TEX,
                'visible_bounds_width': 3, 'visible_bounds_height': 3.5, 'visible_bounds_offset': [0, 1.25, 0],
            },
            'bones': bones,
        }],
    }
