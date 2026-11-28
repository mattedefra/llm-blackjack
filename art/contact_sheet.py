# Tile rendered portraits onto a felt-green sheet for quick review.
#   blender -b --factory-startup -P art/contact_sheet.py -- <out.png> <cols> <img1.png> <img2.png> ...

import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:]
out, cols, paths = argv[0], int(argv[1]), argv[2:]

imgs = []
for p in paths:
    im = bpy.data.images.load(p)
    w, h = im.size
    px = np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4)
    imgs.append(px)

h, w = imgs[0].shape[:2]
rows = (len(imgs) + cols - 1) // cols
sheet = np.zeros((rows * h, cols * w, 4), dtype=np.float32)
sheet[..., 0], sheet[..., 1], sheet[..., 2], sheet[..., 3] = 0.06, 0.33, 0.2, 1.0  # felt green

for i, px in enumerate(imgs):
    r, c = divmod(i, cols)
    r = rows - 1 - r  # Blender images are stored bottom-up
    region = sheet[r * h:(r + 1) * h, c * w:(c + 1) * w]
    a = px[..., 3:4]
    region[..., :3] = px[..., :3] * a + region[..., :3] * (1 - a)

img = bpy.data.images.new("sheet", cols * w, rows * h, alpha=True)
img.pixels = sheet.ravel()
img.filepath_raw = out
img.file_format = "PNG"
img.save()
print("saved", out)
