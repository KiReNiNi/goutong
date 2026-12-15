import sys
from render import render
from PIL import Image, ImageDraw
run = {'rightLeg': {'rot': (32, 0, 0)}, 'leftLeg': {'rot': (-32, 0, 0)},
       'rightArm': {'rot': (-30, 0, 0)}, 'leftArm': {'rot': (30, 0, 0)},
       'cape': {'rot': (45, 0, 0)}, 'drape': {'rot': (15, 0, 0)}, 'skirt': {'scale': (1.12, 1, 1.18)},
       'tassel': {'rot': (0, 0, 18)}, 'sprout': {'rot': (0, 0, 8)}}
secret = len(sys.argv) > 1
views = [({}, 0, -8), ({}, -35, -10), ({}, 180, -8), (run, -40, -10)]
ims = [render(pose=p, yaw=a, pitch=pt, size=(380, 640), scale=13, secret=secret) for p, a, pt in views]
out = Image.new('RGB', (sum(i.width for i in ims), 640))
x = 0
for i in ims: out.paste(i, (x, 0)); x += i.width
out.save(sys.argv[1] if secret else '/home/claude/work/preview.png')
