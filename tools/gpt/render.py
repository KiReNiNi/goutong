"""Tiny z-buffer renderer for the model, to make preview pictures without the game."""
import math
import numpy as np
from PIL import Image
BONES = []

def rot(rx, ry, rz):
    # Bedrock: +x pitches the -z (front) side downward
    # Bedrock: +z swings the bottom of the character's right side (-x) outward (vanilla arm bob)
    ax, ay, az = map(math.radians, (rx, ry, -rz))
    Rx = np.array([[1, 0, 0], [0, math.cos(ax), math.sin(ax)], [0, -math.sin(ax), math.cos(ax)]])
    Ry = np.array([[math.cos(ay), 0, math.sin(ay)], [0, 1, 0], [-math.sin(ay), 0, math.cos(ay)]])
    Rz = np.array([[math.cos(az), -math.sin(az), 0], [math.sin(az), math.cos(az), 0], [0, 0, 1]])
    return Rz @ Ry @ Rx

def bone_mats(pose):
    """pose: bone -> dict(rot=(x,y,z), scale=(x,y,z)). Returns bone -> 4x4 world matrix."""
    info = {n: (p, np.array(pv, float)) for n, p, pv in BONES}
    mats = {}
    def get(n):
        if n in mats: return mats[n]
        parent, pv = info[n]
        st = pose.get(n, {})
        R = rot(*st.get('rot', (0, 0, 0))) @ np.diag(st.get('scale', (1, 1, 1)))
        M = np.eye(4); M[:3, :3] = R; M[:3, 3] = pv - R @ pv
        mats[n] = (get(parent) @ M) if parent else M
        return mats[n]
    for n in info: get(n)
    return mats

def corners(o, s, inf):
    x0, y0, z0 = np.array(o) - inf; x1, y1, z1 = np.array(o) + np.array(s) + inf
    # (top-left, top-right, bottom-left) of each face image, see model.py docstring
    return {
        'front': ((x0, y1, z0), (x1, y1, z0), (x0, y0, z0)),
        'back': ((x1, y1, z1), (x0, y1, z1), (x1, y0, z1)),
        'right': ((x0, y1, z1), (x0, y1, z0), (x0, y0, z1)),
        'left': ((x1, y1, z0), (x1, y1, z1), (x1, y0, z0)),
        'top': ((x0, y1, z1), (x1, y1, z1), (x0, y1, z0)),
        'bottom': ((x0, y0, z0), (x1, y0, z0), (x0, y0, z1)),
    }

FACE_OF = {'north': 'front', 'south': 'back', 'east': 'right', 'west': 'left', 'up': 'top', 'down': 'bottom'}

def render_model(cubes, tex, bones, pose=None, yaw=0, pitch=-8, scale=14, size=(560, 700), bg=(250, 236, 232), cy_frac=0.93):
    """Same renderer for per-face-UV cubes: cube dict has origin, size, bone, uv{face:(u,v,w,h)}."""
    global BONES
    BONES = bones
    mats = bone_mats(pose or {})
    texf = tex.astype(np.float32)
    W, H = size; ss = 2; W2, H2 = W * ss, H * ss
    img = np.zeros((H2, W2, 3), np.float32); img[:] = bg
    zbuf = np.full((H2, W2), np.inf, np.float32)
    ay, ap = math.radians(yaw), math.radians(pitch)
    Ry = np.array([[math.cos(ay), 0, -math.sin(ay)], [0, 1, 0], [math.sin(ay), 0, math.cos(ay)]])
    Rp = np.array([[1, 0, 0], [0, math.cos(ap), -math.sin(ap)], [0, math.sin(ap), math.cos(ap)]])
    View = Rp @ Ry
    light = np.array([-0.35, 0.55, -0.85]); light /= np.linalg.norm(light)
    k = scale * ss; cx, cy = W2 / 2, H2 * cy_frac
    for c in cubes:
        M = mats[c['bone']]
        if 'rot' in c:
            q = np.array(c['piv'], float); Rc = rot(*c['rot']); M = M.copy(); M[:3, 3] = M[:3, :3] @ (q - Rc @ q) + M[:3, 3]; M[:3, :3] = M[:3, :3] @ Rc
        cs = corners(c['origin'], c['size'], 0)
        for f, (fx, fy, fw, fh) in c.get('uv', {}).items():
            A, B, Cc = cs[FACE_OF[f]]
            P3 = [View @ (M[:3, :3] @ np.array(p) + M[:3, 3]) for p in (A, B, Cc)]
            S_ = [np.array([cx + p[0] * k, cy - p[1] * k, p[2]]) for p in P3]
            e1, e2 = S_[1] - S_[0], S_[2] - S_[0]
            det = e1[0] * e2[1] - e1[1] * e2[0]
            if abs(det) < 0.5: continue
            n = np.cross(P3[1] - P3[0], P3[2] - P3[0]); n /= np.linalg.norm(n) + 1e-9
            if n[2] > 0: n = -n
            shade = 0.70 + 0.36 * max(0.0, float(np.dot(n, light)))
            xs_ = [S_[0][0], S_[1][0], S_[2][0], S_[0][0] + e1[0] + e2[0]]
            ys_ = [S_[0][1], S_[1][1], S_[2][1], S_[0][1] + e1[1] + e2[1]]
            x0, x1 = max(0, int(min(xs_))), min(W2 - 1, int(max(xs_)) + 1)
            y0, y1 = max(0, int(min(ys_))), min(H2 - 1, int(max(ys_)) + 1)
            if x0 > x1 or y0 > y1: continue
            gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            dx, dy = gx - S_[0][0], gy - S_[0][1]
            s = (dx * e2[1] - dy * e2[0]) / det
            t = (e1[0] * dy - e1[1] * dx) / det
            inside = (s >= 0) & (s < 1) & (t >= 0) & (t < 1)
            if not inside.any(): continue
            z = S_[0][2] + s * e1[2] + t * e2[2]
            u = np.clip((s * fw).astype(int), 0, fw - 1) + fx
            v = np.clip((t * fh).astype(int), 0, fh - 1) + fy
            texel = texf[v, u]
            ok = inside & (texel[..., 3] > 0) & (z < zbuf[y0:y1 + 1, x0:x1 + 1] - 1e-4)
            zb = zbuf[y0:y1 + 1, x0:x1 + 1]; ib = img[y0:y1 + 1, x0:x1 + 1]
            zb[ok] = z[ok]; ib[ok] = texel[..., :3][ok] * shade
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).resize((W, H), Image.LANCZOS)
