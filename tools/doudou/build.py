"""Write 豆豆大王's model, texture and animations into the resource pack.  python3 tools/doudou/build.py
The model is made from the three-view picture by voxel.py (path set in REF there)."""
import json, os, sys
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
import voxel

RP = os.path.join(os.path.dirname(__file__), '..', '..', 'rp')
def w(rel, obj):
    p = os.path.join(RP, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    json.dump(obj, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False); open(p, 'a').write('\n')

cubes = voxel.build()
tex, used = voxel.pack(cubes, 512)
os.makedirs(os.path.join(RP, 'textures/entity'), exist_ok=True)
Image.fromarray(tex, 'RGBA').save(os.path.join(RP, 'textures/entity/doudou.png'))
geo = voxel.geometry(cubes, 512, 512)
p = os.path.join(RP, 'models/entity/doudou.geo.json')
json.dump(geo, open(p, 'w'), separators=(',', ':')); open(p, 'a').write('\n')

speed = 'math.clamp(query.modified_move_speed, 0, 1)'
w('animations/companion.animation.json', {
    'format_version': '1.8.0',
    'animations': {
        # Steve (other AIs): arms and legs swing
        'animation.aic.walk': {'loop': True, 'bones': {
            'rightLeg': {'rotation': ['variable.tcos0 * 1.0', 0, 0]},
            'leftLeg': {'rotation': ['-variable.tcos0 * 1.0', 0, 0]},
            'rightArm': {'rotation': ['-variable.tcos0 * 0.8', 0, 0]},
            'leftArm': {'rotation': ['variable.tcos0 * 0.8', 0, 0]},
        }},
        # 豆豆大王: little steps under the robe, a small bounce
        'animation.aic.doudou.walk': {'loop': True, 'bones': {
            'rightLeg': {'rotation': ['variable.tcos0 * 0.4', 0, 0]},
            'leftLeg': {'rotation': ['-variable.tcos0 * 0.4', 0, 0]},
            'waist': {'position': [0, 'math.abs(variable.tcos0) / 57.3 * 0.5', 0]},
        }},
        # cape lifts a little with speed and flutters
        'animation.aic.doudou.cape': {'loop': True, 'bones': {
            'cape': {'rotation': [f'{speed} * 14 + math.sin(query.life_time * 110) * 1.5 + math.sin(query.life_time * 760) * 3 * {speed}', 0, 0]},
        }},
        # skirt flares out while moving and sways with the steps
        'animation.aic.doudou.skirt': {'loop': True, 'bones': {
            'skirt': {'rotation': [0, 'variable.tcos0 * 0.08', 0],
                      'scale': [f'1 + {speed} * 0.08', 1, f'1 + {speed} * 0.12']},
        }},
        # the sprout on the head bobs, hair breathes a little
        'animation.aic.doudou.idle': {'loop': True, 'bones': {
            'sprout': {'rotation': [0, 0, 'math.sin(query.life_time * 100) * 6']},
        }},
        # hair streams back and fans out when running, bouncing with the steps
        'animation.aic.doudou.hair': {'loop': True, 'bones': {
            'hairBack': {'rotation': [f'{speed} * 18 + math.abs(variable.tcos0) * 0.08 + math.sin(query.life_time * 120) * 1.2', 0, 0]},
            'hairRight': {'rotation': [0, 0, f'{speed} * 6 + math.sin(query.life_time * 620) * 2 * {speed} + math.sin(query.life_time * 95) * 0.8']},
            'hairLeft': {'rotation': [0, 0, f'-({speed} * 6 + math.sin(query.life_time * 620 + 90) * 2 * {speed} + math.sin(query.life_time * 95 + 40) * 0.8)']},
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

dd = "query.property('aic:skin') == 1"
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
            'doudou_walk': 'animation.aic.doudou.walk',
            'cape': 'animation.aic.doudou.cape',
            'skirt': 'animation.aic.doudou.skirt',
            'idle': 'animation.aic.doudou.idle',
            'hair': 'animation.aic.doudou.hair',
        },
        'scripts': {
            'pre_animation': ['variable.tcos0 = math.cos(query.modified_distance_moved * 38.17) * math.clamp(query.modified_move_speed, 0, 1) * 57.3;'],
            'animate': [{'walk': f"!({dd})"}, 'look_at_target', {'doudou_walk': dd}, {'cape': dd}, {'skirt': dd}, {'idle': dd}, {'hair': dd}],
        },
        'render_controllers': ['controller.render.aic_companion'],
        'spawn_egg': {'base_color': '#f7b5d1', 'overlay_color': '#ffffff'},
    }},
})
print('ok', len(cubes), 'cubes, texture rows', used)
