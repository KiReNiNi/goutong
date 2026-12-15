import pickle, sys
from PIL import Image
import voxel
from render import render_model
cubes, tex = pickle.load(open('/home/claude/work/nini.pkl', 'rb'))
B = voxel.bones_def()
ims = []
for lift, legs in [(0, 0), (20, 20), (36, 40), (50, 55)]:
    P = {'tail': {'rot': (lift * 0.45, 0, 0)}, 'tailLow': {'rot': (lift * 0.55, 0, 0)}, 'rightLeg': {'rot': (legs, 0, 0)}, 'leftLeg': {'rot': (-legs, 0, 0)},
         'rightArm': {'rot': (-legs * 0.7, 0, 0)}, 'leftArm': {'rot': (legs * 0.7, 0, 0)}}
    ims.append(render_model(cubes, tex, B, pose=P, yaw=-90, pitch=-3, size=(360, 600), scale=16.5, cy_frac=0.95, bg=(236, 236, 242)))
    ims.append(render_model(cubes, tex, B, pose=P, yaw=165, pitch=-12, size=(360, 600), scale=16.5, cy_frac=0.95, bg=(236, 236, 242)))
o = Image.new('RGB', (360 * 4, 1200), (236, 236, 242))
for i, im in enumerate(ims): o.paste(im, ((i // 2) * 360, (i % 2) * 600))
o.save(sys.argv[1])
