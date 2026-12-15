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
d = pe['minecraft:client_entity']['description']
d['materials']['nini'] = 'entity_emissive_alpha'   # less alpha in the texture = glows in the dark
d['textures']['nini'] = 'textures/entity/nini'
d['geometry']['nini'] = 'geometry.aic.nini'
d['animations']['nini_coat'] = 'animation.aic.nini.coat'
d['scripts']['initialize'] += ['v.nini_lift = 0.0;']
d['scripts']['pre_animation'] += [
    'v.nini_run = math.clamp(query.modified_move_speed, 0.0, 1.0);',
    't.air = (!query.is_on_ground && !query.is_in_water && !query.is_gliding && !query.is_riding) ? 14.0 : 0.0;',
    't.target = query.is_sleeping ? 0.0 : v.nini_run * (query.is_sprinting ? 38.0 : 16.0) + t.air;',
    'v.nini_lift = v.nini_lift + (t.target - v.nini_lift) * 0.18;',
    'v.nini_flutter = query.is_sprinting ? v.nini_run : v.nini_run * 0.3;',
]
d['scripts']['animate'] = d['scripts']['animate'] + ['nini_coat']
rc = d['render_controllers']
n = 0
for i, e in enumerate(rc):
    if 'controller.render.player.third_person' in e:
        rc[i] = {'controller.render.aic_nini': e['controller.render.player.third_person']}; n += 1
assert n == 1, 'third person controller not found in the vanilla file'
w('entity/player.entity.json', pe)
print('ok', len(cubes), 'cubes, texture', size, 'rows', used)
