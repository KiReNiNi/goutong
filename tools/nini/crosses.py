"""Find the little pink crosses on the coat (to paint them out). python3 crosses.py out.png"""
import sys, numpy as np, cv2
from scipy import ndimage as nd
REF = sys.argv[2] if len(sys.argv) > 2 else __file__.replace('crosses.py', 'ref/three_view.png')
bgr = cv2.imread(REF)
hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(int)  # h 0..179
h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
pink = ((h > 140) | (h < 8)) & (s > 70) & (v > 120)
peach = (h >= 3) & (h < 30) & (s > 40) & (v > 150)
gray = (s < 45) & (v > 140)
cand = pink | peach
lab, n = nd.label(cand)
objs = nd.find_objects(lab)
found = []
for i, sl in enumerate(objs, 1):
    hh, ww = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
    area = int((lab[sl] == i).sum())
    if area < 25 or hh > 40 or ww > 40 or hh < 7 or ww < 7: continue
    fill = area / (hh * ww)
    if fill > 0.78 or max(hh, ww) / min(hh, ww) > 1.8: continue  # checker squares / neon bits
    r0, r1, c0, c1 = sl[0].start - 6, sl[0].stop + 6, sl[1].start - 6, sl[1].stop + 6
    ring = gray[max(r0, 0):r1, max(c0, 0):c1]
    if ring.mean() > 0.18: continue  # inside a buckle frame
    found.append((sl[0].start, sl[0].stop, sl[1].start, sl[1].stop, round(fill, 2)))
if __name__ == '__main__':
    out = bgr.copy()
    for r0, r1, c0, c1, f in found:
        cv2.rectangle(out, (c0 - 2, r0 - 2), (c1 + 1, r1 + 1), (0, 255, 0), 1)
    cv2.imwrite(sys.argv[1], out)
    print(len(found))
