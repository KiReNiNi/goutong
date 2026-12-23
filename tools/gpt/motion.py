"""The movement, for the previews (build.py writes the same numbers as Molang)."""
import math
N = 12
def motion(run, ph):
    s = lambda a: math.sin(math.radians(a)); m = {}; amp = 1.0 if run else 0.0
    for i in range(1, N + 1):
        idle = (1.2 + .25 * i) * s(ph * 360 - 28 * i) * (1 - amp * .6)
        wag = amp * (5.5 + .9 * i) * s(ph * 360 - 32 * i)
        lift = amp * (9 if i <= 4 else 3)
        m[f'tail{i}'] = (lift, 0, idle + wag)
    c, k = math.cos(math.radians(ph * 360)) * 57.3 * amp, math.sin(math.radians(ph * 360)) * 57.3 * amp   # = v.tcos0 / v.gpt_sin in the game
    f = s(ph * 720 + 40)
    m.update(rightLeg=(c * .62 - 6 * amp, 0, 0), leftLeg=(-c * .62 - 6 * amp, 0, 0), rightShin=(max(0, k) * .95 + 10 * amp, 0, 0), leftShin=(max(0, -k) * .95 + 10 * amp, 0, 0),
             rightArm=(-c * .55 , 0, 4 * amp), leftArm=(c * .55, 0, -4 * amp), rightFore=(-26 * amp - max(0, c) * .3, 0, 0), leftFore=(-26 * amp - max(0, -c) * .3, 0, 0),
             body=(6 * amp, 0, 0), head=(-4 * amp, 0, 0), skirtLow=((13 + 2.5 * f) * amp, 0, 0), cloth=((9 + 7 * s(ph * 720 - 30)) * amp + 1.2 * s(ph * 360), 0, 0),
             hairBack=((6 + 1.5 * f) * amp, 0, 0), hairLow=((8 + 4 * s(ph * 720 - 50)) * amp, 0, 2.5 * s(ph * 360) * amp + .8 * s(ph * 360)))
    return m
