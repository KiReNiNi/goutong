"""Render the worst-case running pose from many angles, to look for anything coming apart."""
import pickle, sys
import voxel
from render import render_model
from PIL import Image
cubes, tex = pickle.load(open('/home/claude/work/vox.pkl', 'rb'))
B = voxel.bones_def()
legs = float(sys.argv[2]) if len(sys.argv) > 2 else 15
run = {'rightLeg': {'rot': (legs, 0, 0)}, 'leftLeg': {'rot': (-legs, 0, 0)}, 'cape': {'rot': (float(sys.argv[3]) if len(sys.argv) > 3 else 4, 0, 0)},
       'sprout': {'rot': (0, 0, 6)}, 'hairBack': {'rot': (16, 0, 0)}, 'hairRight': {'rot': (0, 0, 7)},
       'hairLeft': {'rot': (0, 0, -7)}, 'waist': {}}
angles = [(0, -6), (-35, -10), (-90, 0), (-150, -10), (180, -6), (150, -10), (90, 0), (35, -10)]
ims = [render_model(cubes, tex, B, pose=run, yaw=a, pitch=p, size=(400, 660), scale=18.5, cy_frac=0.95) for a, p in angles]
o = Image.new('RGB', (1600, 1320), (250, 236, 232))
for i, im in enumerate(ims): o.paste(im, ((i % 4) * 400, (i // 4) * 660))
o.save(sys.argv[1] if len(sys.argv) > 1 else '/home/claude/work/check.png')
