"""Add 妮妮's model to a minecraft:player client entity file (ours, or one an add-on ships).
Whichever pack's player file the game ends up using, it shows her model in third person."""
import json, re

def loads_lenient(text):
    text = re.sub(r'^\s*//.*$', '', text, flags=re.M)
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    text = re.sub(r',(\s*[}\]])', r'\1', text)
    return json.loads(text)

def patch(pe):
    """Returns a short note of what was done; changes pe in place."""
    d = pe['minecraft:client_entity']['description']
    if d.get('identifier') != 'minecraft:player':
        return None
    d.setdefault('materials', {})['nini'] = 'entity_emissive_alpha'   # less alpha in the texture = glows in the dark
    d.setdefault('textures', {})['nini'] = 'textures/entity/nini'
    d.setdefault('geometry', {})['nini'] = 'geometry.aic.nini'
    d.setdefault('animations', {})['nini_coat'] = 'animation.aic.nini.coat'
    sc = d.setdefault('scripts', {})
    init = sc.setdefault('initialize', [])
    if 'v.nini_lift = 0.0;' not in init: init.append('v.nini_lift = 0.0;')
    pre = sc.setdefault('pre_animation', [])
    for line in [
        'v.nini_run = math.clamp(query.modified_move_speed, 0.0, 1.0);',
        't.air = (!query.is_on_ground && !query.is_in_water && !query.is_gliding && !query.is_riding) ? 14.0 : 0.0;',
        't.target = query.is_sleeping ? 0.0 : v.nini_run * (query.is_sprinting ? 38.0 : 16.0) + t.air;',
        'v.nini_lift = v.nini_lift + (t.target - v.nini_lift) * 0.18;',
        'v.nini_flutter = query.is_sprinting ? v.nini_run : v.nini_run * 0.3;',
    ]:
        if line not in pre: pre.append(line)
    anim = sc.setdefault('animate', [])
    if 'nini_coat' not in anim: anim.append('nini_coat')
    rc = d.setdefault('render_controllers', [])
    done = False
    for i, e in enumerate(rc):
        if isinstance(e, dict):
            k = next(iter(e))
            if k == 'controller.render.aic_nini': done = True
            elif 'third_person' in k and 'spectator' not in k: rc[i] = {'controller.render.aic_nini': e[k]}; done = True
        elif isinstance(e, str) and 'third_person' in e and 'spectator' not in e:
            rc[i] = {'controller.render.aic_nini': '!variable.is_first_person && !variable.map_face_icon'}; done = True
    if not done:
        rc.append({'controller.render.aic_nini': '!variable.is_first_person && !variable.map_face_icon'})
        return 'added (no third-person controller found)'
    return 'replaced third-person controller'
