import pickle, sys
from PIL import Image
from render import render_model
import voxel
cubes, tex = pickle.load(open('/home/claude/work/vox.pkl', 'rb'))
B = voxel.bones_def()
run = {'rightLeg': {'rot': (20, 0, 0)}, 'leftLeg': {'rot': (-20, 0, 0)},
       'cape': {'rot': (20, 0, 0)}, 'skirt': {'scale': (1.1, 1, 1.15)}, 'sprout': {'rot': (0, 0, 8)}}
views = [({}, 0, -4), ({}, -35, -10), ({}, -90, -4), ({}, 180, -4), (run, -40, -10)]
ims = [render_model(cubes, tex, B, pose=p, yaw=a, pitch=pt, size=(380, 640), scale=17) for p, a, pt in views]
out = Image.new('RGB', (sum(i.width for i in ims), 640)); x = 0
for i in ims: out.paste(i, (x, 0)); x += i.width
out.save(sys.argv[1] if len(sys.argv) > 1 else '/home/claude/work/v2.png')
