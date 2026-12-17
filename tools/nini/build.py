"""Write 妮妮's player model into the resource pack.   python3 tools/nini/clean.py && python3 tools/nini/build.py
Third person (and the inventory picture) shows this model for every player on the server; first person keeps the
normal arms so holding and using items still works. The vanilla player file is copied from
ref/player.entity.vanilla-*.json (Mojang bedrock-samples, same game version as the server) and changed a little."""
import copy, glob, json, os, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voxel

D = os.path.dirname(os.path.abspath(__file__))
RP = os.path.join(D, '..', '..', 'rp')
def w(rel, obj, compact=False):
    p = os.path.join(RP, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(obj, f, separators=(',', ':')) if compact else json.dump(obj, f, indent=1, ensure_ascii=False)
        f.write('\n')

cubes = voxel.build()
for size in (512, 1024):
    try: tex, used = voxel.pack(cubes, size); break
    except RuntimeError: pass
th = 1 << (used - 1).bit_length()  # only as tall as needed
os.makedirs(os.path.join(RP, 'textures/entity'), exist_ok=True)
Image.fromarray(tex[:th], 'RGBA').save(os.path.join(RP, 'textures/entity/nini.png'))
w('models/entity/nini.geo.json', voxel.geometry(cubes, size, th), compact=True)

# coat tail: lifts and flies back when running (more when sprinting), floats a little in the air, flutters
w('animations/nini.animation.json', {
    'format_version': '1.8.0',
    'animations': {
        'animation.aic.nini.coat': {'loop': True, 'bones': {
            'tail': {'rotation': ['v.nini_lift * 0.45', 0, 0]},
            'tailLow': {'rotation': ['v.nini_lift * 0.55 + math.sin(query.life_time * 900) * 4 * v.nini_flutter', 0, 0]},
        }},
    },
})

w('render_controllers/nini.render_controllers.json', {
    'format_version': '1.8.0',
    'render_controllers': {
        'controller.render.aic_nini': {
            'geometry': 'Geometry.nini',
            'materials': [{'*': 'Material.nini'}],
            'textures': ['Texture.nini'],
        }
    },
})

src = sorted(glob.glob(os.path.join(D, 'ref', 'player.entity.vanilla-*.json')))[-1]
pe = json.load(open(src, encoding='utf-8'))
from player_patch import patch
assert patch(pe) == 'replaced third-person controller'
w('entity/player.entity.json', pe)
print('ok', len(cubes), 'cubes, texture', size, 'rows', used)
