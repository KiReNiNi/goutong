"""Write GPT's model, texture and movement into the resource pack.   python3 tools/gpt/build.py
Run after tools/doudou/build.py (that one writes the shared companion files for 豆豆大王 and Steve only)."""
import json, os, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import model as voxel
from motion import N
RP = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'rp')
rd = lambda rel: json.load(open(os.path.join(RP, rel), encoding='utf-8'))
def w(rel, obj, compact=False):
    with open(os.path.join(RP, rel), 'w', encoding='utf-8') as f:
        json.dump(obj, f, separators=(',', ':')) if compact else json.dump(obj, f, indent=1, ensure_ascii=False)
        f.write('\n')
cubes = voxel.CUBES; tex, used = voxel.pack(cubes)
Image.fromarray(tex, 'RGBA').save(os.path.join(RP, 'textures/entity/gpt.png'))
w('models/entity/gpt.geo.json', voxel.geometry(cubes, tex.shape[1], tex.shape[0]), compact=True)

run, t = 'v.gpt_run', 'query.life_time'
c, k, f = 'variable.tcos0', 'v.gpt_sin', f'math.sin({t} * 960 + 40)'
bones = {
    'body': [f'6 * {run}', 0, 0], 'head': [f'-4 * {run}', 0, 0],
    'rightLeg': [f'{c} * 0.62 - 6 * {run}', 0, 0], 'leftLeg': [f'-{c} * 0.62 - 6 * {run}', 0, 0],
    'rightShin': [f'math.max(0, {k}) * 0.95 + 10 * {run}', 0, 0], 'leftShin': [f'math.max(0, -{k}) * 0.95 + 10 * {run}', 0, 0],
    'rightArm': [f'-{c} * 0.55', 0, f'4 * {run}'], 'leftArm': [f'{c} * 0.55', 0, f'-4 * {run}'],
    'rightFore': [f'-26 * {run} - math.max(0, {c}) * 0.3', 0, 0], 'leftFore': [f'-26 * {run} - math.max(0, -{c}) * 0.3', 0, 0],
    'skirtLow': [f'(13 + 2.5 * {f}) * {run}', 0, 0], 'cloth': [f'(9 + 7 * math.sin({t} * 960 - 30)) * {run} + 1.2 * math.sin({t} * 90)', 0, 0],
    'hairBack': [f'(6 + 1.5 * {f}) * {run}', 0, 0], 'hairLow': [f'(8 + 4 * math.sin({t} * 960 - 50)) * {run}', 0, f'2.5 * math.sin({t} * 480) * {run} + 0.8 * math.sin({t} * 90)'],
}
for i in range(1, N + 1):   # a wave runs down the tail: slow and small when standing, a big whip when running
    bones[f'tail{i}'] = [f'{9 if i <= 4 else 3} * {run}', 0, f'{round(1.2 + .25 * i, 2)} * math.sin({t} * 110 - {28 * i}) * (1 - 0.6 * {run}) + {round(5.5 + .9 * i, 2)} * math.sin({t} * 480 - {32 * i}) * {run}']
an = rd('animations/companion.animation.json')
an['animations']['animation.aic.gpt.walk'] = {'loop': True, 'bones': {n: {'rotation': v} for n, v in bones.items()}}
w('animations/companion.animation.json', an)

rc = rd('render_controllers/companion.render_controllers.json'); c = rc['render_controllers']['controller.render.aic_companion']
c['arrays'] = {'geometries': {'Array.geo': ['Geometry.default', 'Geometry.doudou', 'Geometry.gpt']},
               'textures': {'Array.skin': ['Texture.default', 'Texture.doudou', 'Texture.gpt']},
               'materials': {'Array.mat': ['Material.default', 'Material.default', 'Material.glow']}}
ix = "math.clamp(query.property('aic:skin'), 0, 2)"
c['geometry'] = f'Array.geo[{ix}]'; c['textures'] = [f'Array.skin[{ix}]']; c['materials'] = [{'*': f'Array.mat[{ix}]'}]
w('render_controllers/companion.render_controllers.json', rc)

en = rd('entity/companion.entity.json'); d = en['minecraft:client_entity']['description']
d['materials']['glow'] = 'entity_emissive_alpha'; d['textures']['gpt'] = 'textures/entity/gpt'; d['geometry']['gpt'] = 'geometry.aic.gpt'
d['animations']['gpt_walk'] = 'animation.aic.gpt.walk'
s = d['scripts']; s['initialize'] = ['v.gpt_run = 0.0;', 'v.gpt_sin = 0.0;']
s['pre_animation'] = [p for p in s['pre_animation'] if 'gpt_' not in p] + ['v.gpt_sin = math.sin(query.modified_distance_moved * 38.17) * math.clamp(query.modified_move_speed, 0, 1) * 57.3;', 'v.gpt_run = v.gpt_run + (math.clamp(query.modified_move_speed, 0, 1) - v.gpt_run) * 0.12;']
is_ = lambda n: f"query.property('aic:skin') == {n}"
s['animate'] = [{'walk': is_(0)}, 'look_at_target', {'doudou_walk': is_(1)}, {'idle': is_(1)}, {'gpt_walk': is_(2)}]
w('entity/companion.entity.json', en)
print('ok', len(cubes), 'cubes, texture', tex.shape, 'rows', used)
