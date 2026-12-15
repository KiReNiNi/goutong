"""Paint the hanging pendants and most little crosses out of the three-view picture.
python3 clean.py  ->  ref/clean.png  (the model is built from that)"""
import os, numpy as np, cv2
D = os.path.dirname(os.path.abspath(__file__))
img = cv2.imread(os.path.join(D, 'ref', 'three_view.png'))
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(int)
h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
# not the dark coat cloth: pink / peach / gold / whitish pixels
bright = (v > 115) & ~((s < 60) & (v < 170))

# (x0, y0, x1, y1, mode)  'pink' = only the bright pixels in the box, 'all' = the whole box
BOXES = [
    # front: crosses on the lower coat (the chest ones stay)
    (192, 642, 218, 668, 'pink'), (238, 640, 266, 670, 'pink'), (242, 535, 268, 562, 'pink'),
    (435, 518, 458, 545, 'pink'), (450, 545, 476, 572, 'pink'), (455, 575, 482, 602, 'pink'),
    (462, 603, 490, 632, 'pink'), (455, 640, 482, 668, 'pink'),
    # side: crosses on the coat, the charm, the strap on the hood, the cross hanging from the headphone
    (762, 452, 792, 478, 'pink'), (765, 505, 795, 532, 'pink'), (770, 548, 800, 578, 'pink'),
    (765, 578, 795, 600, 'pink'), (795, 598, 822, 634, 'pink'), (836, 596, 862, 642, 'all'), (798, 568, 822, 592, 'pink'),
    (858, 636, 884, 662, 'pink'), (922, 642, 950, 670, 'pink'), (906, 576, 932, 603, 'pink'),
    (918, 543, 942, 568, 'pink'), (800, 150, 835, 205, 'pink'), (760, 252, 788, 296, 'all'),
    # back: the X and the hanging cross on the hood, the crosses down the middle of the hem
    (1422, 168, 1453, 198, 'pink'), (1428, 252, 1453, 300, 'all'), (1420, 600, 1462, 688, 'pink'),
    (1290, 548, 1320, 574, 'pink'),
]
mask = np.zeros(img.shape[:2], np.uint8)
for x0, y0, x1, y1, mode in BOXES:
    sub = np.ones((y1 - y0, x1 - x0), bool) if mode == 'all' else bright[y0:y1, x0:x1]
    mask[y0:y1, x0:x1][sub] = 255
mask = cv2.dilate(mask, np.ones((3, 3), np.uint8))
out = cv2.inpaint(img, mask, 6, cv2.INPAINT_TELEA)
# the hanging pendants under the hem (and the hanging cross on the hood side) are not part of the figure:
# paint them background so the outline drops them
bgc = (230, 225, 225)
for x0, y0, x1, y1 in [(170, 708, 232, 770), (462, 708, 520, 770), (740, 708, 798, 770), (1270, 708, 1325, 770), (1540, 708, 1600, 770)]:
    out[y0:y1, x0:x1] = bgc
cv2.imwrite(os.path.join(D, 'ref', 'clean.png'), out)
print('cleaned', int((mask > 0).sum()), 'px')
