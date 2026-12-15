"""Write 豆豆大王's model, texture and animations into the resource pack.  python3 tools/doudou/build.py"""
import json, os, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from model import build, geometry_json

RP = os.path.join(os.path.dirname(__file__), '..', '..', 'rp')
def w(rel, obj):
    p = os.path.join(RP, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    json.dump(obj, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False); open(p, 'a').write('\n')

tex, cubes = build(secret=True)
os.makedirs(os.path.join(RP, 'textures/entity'), exist_ok=True)
Image.fromarray(tex, 'RGBA').save(os.path.join(RP, 'textures/entity/doudou.png'))
w('models/entity/doudou.geo.json', geometry_json(cubes))

speed = 'math.clamp(query.modified_move_speed, 0, 1)'
w('animations/companion.animation.json', {
    'format_version': '1.8.0',
    'animations': {
        # walking: legs swing a bit less than vanilla so they stay under the skirt
        'animation.aic.walk': {'loop': True, 'bones': {
            'rightLeg': {'rotation': ['variable.tcos0 * 1.0', 0, 0]},
            'leftLeg': {'rotation': ['-variable.tcos0 * 1.0', 0, 0]},
            'rightArm': {'rotation': ['-variable.tcos0 * 0.8', 0, 0]},
            'leftArm': {'rotation': ['variable.tcos0 * 0.8', 0, 0]},
        }},
        # cape flies back with speed and flutters; side drape follows a little
        'animation.aic.doudou.cape': {'loop': True, 'bones': {
            'cape': {'rotation': [f'{speed} * 55 + math.sin(query.life_time * 110) * 2.5 + math.sin(query.life_time * 760) * 4 * {speed}', 0, 0]},
            'drape': {'rotation': [f'{speed} * 18 + math.sin(query.life_time * 690) * 2 * {speed}', 0, 0]},
        }},
        # skirt flares out while moving and sways with the steps
        'animation.aic.doudou.skirt': {'loop': True, 'bones': {
            'skirt': {'rotation': [0, 'variable.tcos0 * 0.1', 0],
                      'scale': [f'1 + {speed} * 0.12', 1, f'1 + {speed} * 0.18']},
        }},
        # pouch tassel swings, the sprout on the head bobs
        'animation.aic.doudou.idle': {'loop': True, 'bones': {
            'tassel': {'rotation': [f'math.sin(query.life_time * 420) * 14 * {speed}',
                                    0, f'math.sin(query.life_time * 160) * (4 + 14 * {speed})']},
            'sprout': {'rotation': [0, 0, 'math.sin(query.life_time * 100) * 6']},
        }},
    },
})

w('render_controllers/companion.render_controllers.json', {
    'format_version': '1.8.0',
    'render_controllers': {
        'controller.render.aic_companion': {
            'arrays': {
                'geometries': {'Array.geo': ['Geometry.default', 'Geometry.doudou']},
                'textures': {'Array.skin': ['Texture.default', 'Texture.doudou']},
            },
            'geometry': "Array.geo[math.clamp(query.property('aic:skin'), 0, 1)]",
            'materials': [{'*': 'Material.default'}],
            'textures': ["Array.skin[math.clamp(query.property('aic:skin'), 0, 1)]"],
        }
    },
})

w('entity/companion.entity.json', {
    'format_version': '1.10.0',
    'minecraft:client_entity': {'description': {
        'identifier': 'aic:companion',
        'materials': {'default': 'entity_alphatest'},
        'textures': {'default': 'textures/entity/steve', 'doudou': 'textures/entity/doudou'},
        'geometry': {'default': 'geometry.humanoid.custom', 'doudou': 'geometry.aic.doudou'},
        'animations': {
            'walk': 'animation.aic.walk',
            'look_at_target': 'animation.humanoid.look_at_target.default',
            'cape': 'animation.aic.doudou.cape',
            'skirt': 'animation.aic.doudou.skirt',
            'idle': 'animation.aic.doudou.idle',
        },
        'scripts': {
            'pre_animation': ['variable.tcos0 = math.cos(query.modified_distance_moved * 38.17) * math.clamp(query.modified_move_speed, 0, 1) * 57.3;'],
            'animate': ['walk', 'look_at_target', {'cape': "query.property('aic:skin') == 1"},
                        {'skirt': "query.property('aic:skin') == 1"}, {'idle': "query.property('aic:skin') == 1"}],
        },
        'render_controllers': ['controller.render.aic_companion'],
        'spawn_egg': {'base_color': '#f7b5d1', 'overlay_color': '#ffffff'},
    }},
})
print('ok', len(cubes), 'cubes')
