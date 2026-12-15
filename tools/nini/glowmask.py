"""Which pixels of the picture glow: the neon lines, the ear lights, the headphone lights (not the pink checks)."""
import numpy as np
from scipy import ndimage as nd

def glow_mask(img):
    r, g, b = img[..., 0], img[..., 1], img[..., 2]
    neon = (r > 215) & (g < 62) & (b > 178)
    core = (r > 235) & (g > 140) & (b > 235)            # white-hot middle of a neon line
    neon |= core & nd.binary_dilation(neon, iterations=2)
    blobs = nd.binary_opening(neon, structure=np.ones((9, 9)))   # pink checks: filled squares
    lines = neon & ~nd.binary_dilation(blobs, iterations=2)
    lab, n = nd.label(lines)
    sizes = nd.sum(lines, lab, range(1, n + 1))
    keep = np.zeros(n + 1, bool); keep[1:] = sizes >= 40
    rows = np.arange(img.shape[0])[:, None] * np.ones(img.shape[1])[None]
    small_head = np.zeros(n + 1, bool)
    for q, sl in enumerate(nd.find_objects(lab), 1):
        c = (sl[1].start + sl[1].stop) / 2
        lights = abs(c - 341) > 150 if c < 560 else (c < 875 if c < 1030 else True)  # not in the hair
        if sl[0].stop < 330 and sizes[q - 1] >= 8 and lights: small_head[q] = True  # headphone / hood lights
    out = (keep | small_head)[lab].astype(np.float32)
    out[724:] = 0  # nothing glows on the boots
    # the cat ears' inside
    ear = (rows < 168) & (r > 235) & (b > 230) & (g > 60) & (g < 215)
    out = np.maximum(out, ear * 0.8)
    return nd.gaussian_filter(out, 0.6).clip(0, 1)
