"""Preview pictures of the model: python3 preview.py out.png [pose]   pose: stand | run"""
import pickle, sys
import numpy as np
from PIL import Image, ImageDraw
import voxel
from render import render_model
cubes, tex = pickle.load(open('/home/claude/work/nini.pkl', 'rb'))
B = voxel.bones_def()
pose = sys.argv[2] if len(sys.argv) > 2 else 'stand'
lift = float(sys.argv[3]) if len(sys.argv) > 3 else 38
P = {'stand': {},
     'run': {'tail': {'rot': (lift * 0.45, 0, 0)}, 'tailLow': {'rot': (lift * 0.55, 0, 0)}, 'rightLeg': {'rot': (45, 0, 0)}, 'leftLeg': {'rot': (-45, 0, 0)},
             'rightArm': {'rot': (-35, 0, 0)}, 'leftArm': {'rot': (35, 0, 0)}}}[pose]
angles = [(0, -4), (-40, -8), (-90, -2), (-140, -8), (180, -4), (140, -8), (90, -2), (40, -8)]
ims = [render_model(cubes, tex, B, pose=P, yaw=a, pitch=p, size=(360, 600), scale=16.5, cy_frac=0.95, bg=(236, 236, 242)) for a, p in angles]
o = Image.new('RGB', (1440, 1200), (236, 236, 242))
for i, im in enumerate(ims): o.paste(im, ((i % 4) * 360, (i // 4) * 600))
o.save(sys.argv[1])
