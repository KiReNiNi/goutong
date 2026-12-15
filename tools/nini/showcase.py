"""Pictures for 妮妮 to look at: python3 showcase.py outdir"""
import pickle, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import voxel
from render import render_model
out = sys.argv[1]
cubes, tex = pickle.load(open('/home/claude/work/nini.pkl', 'rb'))
B = voxel.bones_def()
BG = (238, 236, 244)
def R(pose=None, yaw=0, pitch=-5, im=tex, bg=BG):
    return render_model(cubes, im, B, pose=pose or {}, yaw=yaw, pitch=pitch, size=(420, 680), scale=19, cy_frac=0.95, bg=bg)
def strip(ims, bg=BG):
    o = Image.new('RGB', (420 * len(ims), 680), bg)
    for i, im in enumerate(ims): o.paste(im, (i * 420, 0))
    return o
strip([R(yaw=0), R(yaw=-40, pitch=-8), R(yaw=-90), R(yaw=180)]).save(f'{out}/nini_1_stand.png')
def run(lift, legs, arm=0.7):
    return {'tail': {'rot': (lift * 0.45, 0, 0)}, 'tailLow': {'rot': (lift * 0.55, 0, 0)},
            'rightLeg': {'rot': (legs, 0, 0)}, 'leftLeg': {'rot': (-legs, 0, 0)},
            'rightArm': {'rot': (-legs * arm, 0, 0)}, 'leftArm': {'rot': (legs * arm, 0, 0)}}
strip([R(run(16, 25), yaw=-90), R(run(38, 50), yaw=-90), R(run(38, -50), yaw=160, pitch=-12), R(run(38, 50), yaw=-130, pitch=-10)]).save(f'{out}/nini_2_run.png')
g = np.where(tex[..., 3] > 0, (255 - tex[..., 3].astype(np.float32)) / voxel.GLOW_ALPHA, 0)
dark = tex.copy().astype(np.float32); dark[..., :3] *= (0.2 + 0.8 * g[..., None]); dark = dark.astype(np.uint8)
NB = (16, 14, 28)
strip([R(yaw=-25, im=dark, bg=NB), R(yaw=180, im=dark, bg=NB)], NB).save(f'{out}/nini_3_night.png')
