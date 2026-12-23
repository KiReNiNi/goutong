"""python3 preview.py out.png [stand|run] [phase 0..1]"""
import math, pickle, sys
import numpy as np
from PIL import Image
import model as voxel
from render import render_model
cubes, tex = pickle.load(open('/home/claude/work/gpt3.pkl', 'rb'))
BD = voxel.bones_def(); B = [b[:3] for b in BD]
def pose(kind='stand', ph=0.0):
    p = {b[0]: {'rot': tuple(b[3])} for b in BD}
    def add(n, x=0, y=0, z=0): a = p[n]['rot']; p[n] = {'rot': (a[0] + x, a[1] + y, a[2] + z)}
    from motion import motion
    for n, (x, y, z) in motion(kind == 'run', ph).items(): add(n, x, y, z)
    return p
if __name__ == '__main__':
    kind = sys.argv[2] if len(sys.argv) > 2 else 'stand'; ph = float(sys.argv[3]) if len(sys.argv) > 3 else 0
    t2 = tex.copy(); t2[..., 3] = np.where(tex[..., 3] > 0, 255, 0)
    P = pose(kind, ph); o = Image.new('RGB', (1840, 1400))
    for i, (a, q) in enumerate([(0, -4), (-35, -8), (-90, -2), (-140, -8), (180, -4), (140, -8), (90, -2), (35, -8)]):
        o.paste(render_model(cubes, t2, B, pose=P, yaw=a, pitch=q, size=(460, 700), scale=20, cy_frac=.95, bg=(206, 222, 236)), ((i % 4) * 460, i // 4 * 700))
    o.save(sys.argv[1])
