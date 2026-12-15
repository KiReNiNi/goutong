"""Night preview: everything dark except what glows (the texture's glow mask)."""
import pickle, sys
import numpy as np
from PIL import Image
import voxel
from render import render_model
cubes, tex = pickle.load(open('/home/claude/work/nini.pkl', 'rb'))
g = np.where(tex[..., 3] > 0, (255 - tex[..., 3].astype(np.float32)) / voxel.GLOW_ALPHA, 0)
dark = tex.copy().astype(np.float32)
dark[..., :3] = dark[..., :3] * (0.22 + 0.78 * g[..., None])
dark = dark.astype(np.uint8)
B = voxel.bones_def()
ims = [render_model(cubes, im, B, yaw=a, pitch=p, size=(360, 600), scale=16.5, cy_frac=0.95, bg=bg)
       for im, bg in ((tex, (236, 236, 242)), (dark, (18, 16, 30))) for a, p in ((-30, -6), (160, -8))]
o = Image.new('RGB', (1440, 600))
for i, im in enumerate(ims): o.paste(im, (i * 360, 0))
o.save(sys.argv[1])
print('glow texels', int((g > 0.05).sum()), 'of', int((tex[..., 3] > 0).sum()))
tex[..., 3] = np.where(tex[..., 3] > 0, 255, 0)
