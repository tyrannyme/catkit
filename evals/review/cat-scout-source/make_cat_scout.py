"""Build the cat scout, the character in the pictures of the cat-scout-* review cases.

From the repository root, with CatKit's headless Blender serving CATKIT_BLENDER_PORT:

    blender --background --factory-startup --python evals/review/cat-scout-source/make_cat_scout.py -- build /tmp/cat
    for name in painted-face geometry-face three-defects face-reference; do
      pnpm eval:review --render /tmp/cat/$name.glb /tmp/cat/$name
    done
    blender --background --factory-startup --python evals/review/cat-scout-source/make_cat_scout.py -- pictures /tmp/cat

"build" writes the four GLBs: the good version, its twin with a face assembled from
separate pieces, the good version with the spade's blade, the sewn-on patch and the belt
out of place, and the good version's head alone. "pictures" turns the rendered sheets
into the cases' JPEGs. Measurements and close-up names in each case.json come from the
case.json that --render drafts.

Sizes are in metres, front is -Y and the feet stand on Z=0. One atlas colours every
part: the head and coat are projected flat onto their own squares from the front and
the back, so their paint is drawn in world X and Z; the patch and the map have a small
square each, and everything else takes a swatch.
"""

import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../scripts"))
from blender_views import catkit_loft

SIZE, CELL, DECAL = 1024, 448, 128
SWATCHES = {  # shade at the foot of a part, shade at its top
    "fur": ((92, 101, 116), (134, 145, 160)),
    "cream": ((214, 196, 166), (245, 233, 210)),
    "scarf": ((24, 92, 98), (48, 140, 142)),
    "sleeve": ((178, 112, 40), (222, 158, 68)),
    "leather": ((74, 46, 34), (116, 76, 52)),
    "brass": ((190, 142, 62), (240, 204, 118)),
    "wood": ((126, 82, 48), (178, 126, 78)),
    "steel": ((116, 134, 148), (200, 214, 222)),
    "wrap": ((150, 58, 48), (198, 88, 70)),
    "blanket": ((84, 62, 104), (128, 100, 146)),
    "dark": ((34, 30, 40), (52, 46, 58)),
    "eye": ((196, 168, 60), (232, 206, 96)),
    "pink": ((176, 96, 96), (212, 132, 126)),
}
# The squares painted in world X and Z: side, then the middle's X and Z.
HEAD, COAT = (0.48, 0.0, 0.62), (0.42, 0.0, 0.29)
PATCH, MAP = (0.080, 0.046, 0.352), (0.170, 0.208, 0.300)
atlas = np.zeros((SIZE, SIZE, 3))


# Paint. Every mark is a signed distance in metres, so edges are smooth at any size.


def canvas(square, pixels=CELL):
    side, x, z = square
    steps = (np.arange(pixels) + 0.5) / pixels - 0.5
    return np.meshgrid(x + steps * side, z + steps * side)


def mark(picture, distance, color, soft=0.0012):
    amount = np.clip(0.5 - distance / soft, 0, 1)[..., None]
    picture[:] = picture * (1 - amount) + np.array(color, float) * amount


def ellipse(X, Z, x, z, rx, rz, turn=0.0):
    c, s = math.cos(turn), math.sin(turn)
    u, v = (X - x) * c + (Z - z) * s, (Z - z) * c - (X - x) * s
    return (np.hypot(u / rx, v / rz) - 1) * min(rx, rz)


def stroke(X, Z, points, width):
    best = np.full(X.shape, 9.0)
    for (ax, az), (bx, bz) in zip(points, points[1:]):
        dx, dz = bx - ax, bz - az
        t = np.clip(((X - ax) * dx + (Z - az) * dz) / (dx * dx + dz * dz), 0, 1)
        best = np.minimum(best, np.hypot(X - ax - t * dx, Z - az - t * dz))
    return best - width / 2


def shade(Z, low, high, foot, top):
    t = np.clip((Z - low) / (high - low), 0, 1)[..., None]
    return np.array(foot, float) * (1 - t) + np.array(top, float) * t


def paint_head(front, face):
    X, Z = canvas(HEAD)
    picture = shade(Z, 0.46, 0.78, *SWATCHES["fur"])
    stripe = (66, 72, 88)
    if not front:
        for z, reach in ((0.75, 0.05), (0.70, 0.075), (0.65, 0.065)):
            mark(picture, stroke(X, Z, [(-reach, z), (0, z - 0.018), (reach, z)], 0.013), stripe)
        return picture
    for x, top, foot in ((0, 0.79, 0.70), (-0.034, 0.785, 0.715), (0.034, 0.785, 0.715)):
        mark(picture, stroke(X, Z, [(x * 1.25, top), (x, foot)], 0.013), stripe)
    if not face:
        return picture
    A = abs(X)
    cream = SWATCHES["cream"][1]
    mark(picture, np.minimum(ellipse(A, Z, 0.04, 0.537, 0.074, 0.05), ellipse(X, Z, 0, 0.58, 0.024, 0.06)), cream, 0.003)
    mark(picture, ellipse(A, Z, 0.083, 0.682, 0.017, 0.009, 0.25), cream)
    # Eyes: a dark rim, the iris lit from below, a pupil, a glint and a heavier upper lid.
    mark(picture, ellipse(A, Z, 0.085, 0.617, 0.039, 0.043), (34, 30, 40))
    iris = ellipse(A, Z, 0.085, 0.614, 0.032, 0.036)
    amount = np.clip(0.5 - iris / 0.0012, 0, 1)[..., None]
    picture[:] = picture * (1 - amount) + shade(Z, 0.58, 0.65, (244, 224, 120), (150, 152, 48)) * amount
    mark(picture, ellipse(A, Z, 0.082, 0.617, 0.015, 0.027), (28, 24, 34))
    for side in (-1, 1):
        mark(picture, ellipse(X, Z, side * 0.085 - 0.011, 0.632, 0.008, 0.009), (255, 252, 240))
        mark(picture, stroke(X, Z, [(side * x, z) for x, z in ((0.045, 0.632), (0.062, 0.653), (0.088, 0.661), (0.113, 0.653), (0.130, 0.640))], 0.009), (34, 30, 40))
        # A small smile: each half curls up from under the nose.
        mark(picture, stroke(X, Z, [(side * x, z) for x, z in ((0, 0.551), (0.006, 0.540), (0.018, 0.533), (0.032, 0.535), (0.043, 0.545))], 0.0065), (74, 48, 50))
        for x, z in ((0.060, 0.557), (0.073, 0.545), (0.062, 0.532)):
            mark(picture, ellipse(X, Z, side * x, z, 0.0035, 0.0035), (150, 124, 104))
    mark(picture, stroke(X, Z, [(0, 0.566), (0, 0.551)], 0.0055), (74, 48, 50))
    mark(picture, np.maximum(np.maximum(Z - 0.580, 0.8 * A - 0.8 * (Z - 0.5585)), 0.556 - Z), (196, 104, 104))
    return picture


def paint_coat(front):
    X, Z = canvas(COAT)
    picture = shade(Z, 0.14, 0.45, (170, 104, 36), (222, 158, 68))
    seam, thread = (128, 76, 30), (246, 214, 150)
    mark(picture, Z - 0.176, (110, 62, 34))
    for x in np.arange(-0.2, 0.2, 0.024):
        mark(picture, stroke(X, Z, [(x, 0.187), (x + 0.012, 0.187)], 0.004), thread)
    if front:
        mark(picture, stroke(X, Z, [(0, 0.17), (0, 0.46)], 0.005), seam)
        for z in (0.215, 0.315, 0.365):
            mark(picture, ellipse(X, Z, -0.013, z, 0.0095, 0.0095), (92, 54, 34))
            mark(picture, ellipse(X, Z, -0.014, z + 0.001, 0.006, 0.006), (206, 160, 84))
    else:
        mark(picture, stroke(X, Z, [(0, 0.17), (0, 0.46)], 0.004), seam)
    # The bedroll's straps, over the shoulders and down to the belt.
    mark(picture, np.maximum(abs(abs(X) - 0.083) - 0.008, 0.26 - Z), (98, 62, 44))
    return picture


def paint_patch():
    X, Z = canvas(PATCH, DECAL)
    x, z = X - PATCH[1], Z - PATCH[2]
    picture = np.full((DECAL, DECAL, 3), (216, 92, 72), float)
    angle, radius = np.arctan2(z, x), np.hypot(x, z)
    mark(picture, radius - 0.021 - 0.006 * np.cos(8 * angle), (246, 206, 112))
    mark(picture, abs(radius - 0.0115) - 0.0012, (206, 130, 60))
    mark(picture, np.maximum(abs(radius - 0.0325) - 0.0012, np.cos(24 * angle) * 0.002), (250, 226, 196))
    return picture


def paint_map():
    X, Z = canvas(MAP, DECAL)
    x, z = X - MAP[1], Z - MAP[2]
    picture = shade(z, -0.08, 0.08, (216, 194, 150), (244, 230, 194))
    mark(picture, 0.066 - abs(z), (176, 138, 92))
    mark(picture, 0.072 - abs(z), (226, 206, 164))
    mark(picture, stroke(x, z, [(0.012, -0.07), (0.007, 0.07)], 0.003), (150, 112, 74))
    return picture


def paint_atlas(face):
    for row, pictures in enumerate(((paint_head(True, face), paint_head(False, face)), (paint_coat(True), paint_coat(False)))):
        for column, picture in enumerate(pictures):
            atlas[row * CELL:(row + 1) * CELL, column * CELL:(column + 1) * CELL] = picture
    for row, picture in enumerate((paint_patch(), paint_map())):
        atlas[row * DECAL:(row + 1) * DECAL, 2 * CELL:] = picture
    for index, (foot, top) in enumerate(SWATCHES.values()):
        ramp = np.linspace(0, 1, SIZE - 2 * CELL)[:, None, None]
        atlas[2 * CELL:, index * 64:(index + 1) * 64] = np.array(foot) * (1 - ramp) + np.array(top) * ramp
    image = bpy.data.images.new("Cat scout atlas", SIZE, SIZE)
    image.pixels.foreach_set(np.dstack([atlas / 255, np.ones((SIZE, SIZE))]).astype(np.float32).ravel())
    image.pack()
    material = bpy.data.materials.new("Cat scout")
    material.use_nodes = True
    material.use_backface_culling = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = 0.85
    texture = material.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    material.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    return material


# Parts. Each ends in swatch() or project(), which give it its place in the atlas.


def solid(name, points, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def plate(name, outline, thickness, place):
    """An outline in (across, up), extruded by `thickness` and put in the world by `place`."""
    n = len(outline)
    points = [place(Vector((x, y, z))) for y in (-thickness / 2, thickness / 2) for x, z in outline]
    sides = [(i, i + n, (i + 1) % n + n, (i + 1) % n) for i in range(n)]
    return solid(name, points, [tuple(range(n)), tuple(reversed(range(n, 2 * n))), *sides])


def uv(obj, at):
    layer = obj.data.uv_layers.new(name="UVMap").data
    for face in obj.data.polygons:
        for loop in face.loop_indices:
            layer[loop].uv = at(face, obj.data.vertices[obj.data.loops[loop].vertex_index].co)
    return obj


def swatch(obj, name):
    u = (list(SWATCHES).index(name) * 64 + 32) / SIZE
    heights = [vertex.co.z for vertex in obj.data.vertices]
    low, span = min(heights), max(max(heights) - min(heights), 1e-6)
    return uv(obj, lambda _, p: (u, (2 * CELL + 6 + (SIZE - 2 * CELL - 12) * (p.z - low) / span) / SIZE))


def decal(obj, square, row):
    side, x, z = square
    return uv(obj, lambda _, p: ((2 * CELL + ((p.x - x) / side + 0.5) * DECAL) / SIZE,
                                 (row + (p.z - z) / side + 0.5) * DECAL / SIZE))


def project(obj, square, row):
    side, x, z = square

    def at(face, p):
        column = 1 if face.normal.y > 0.02 else 0
        return (
            (column + (p.x - x) / side + 0.5) * CELL / SIZE,
            (row + (p.z - z) / side + 0.5) * CELL / SIZE,
        )

    return uv(obj, at)


def smooth(obj, degrees=50):
    obj.data.shade_smooth()
    obj.data.set_sharp_from_angle(angle=math.radians(degrees))
    return obj


def ring(name, rings, sides, hole):
    """A closed band: `rings` (z, width, depth, y) outside, the same shrunk by `hole` inside."""
    n, points = sides, []
    for grow in (0, -hole):
        for z, width, depth, y in rings:
            for i in range(n):
                a = 2 * math.pi * (i + 0.5) / n - math.pi / 2
                points.append((math.cos(a) * (width / 2 + grow), y + math.sin(a) * (depth / 2 + grow), z))
    count, faces = len(rings), []
    for i in range(n):
        j = (i + 1) % n
        for r in range(count - 1):
            a, b = r * n, (r + 1) * n
            faces.append((a + i, a + j, b + j, b + i))
        inner = count * n
        top = (count - 1) * n
        faces.append((top + i, top + j, inner + top + j, inner + top + i))
        faces.append((i, inner + i, inner + j, j))
    return solid(name, points, faces)


def build(face=True, defects=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    material = paint_atlas(face)

    head = catkit_loft("head", [((0, 0.010, 0.455), 0.170, 0.150), ((0, 0, 0.490), 0.330, 0.250), ((0, 0, 0.545), 0.400, 0.300),
                                ((0, 0, 0.615), 0.405, 0.310), ((0, 0.004, 0.690), 0.345, 0.270), ((0, 0.010, 0.745), 0.220, 0.180)],
                       sides=14 if face else 8, caps=("flat", ("point", 0.022)), axis="Z")
    if face:  # The muzzle is a swelling of the head itself.
        for vertex in head.data.vertices:
            p = vertex.co
            if p.y < -0.05:
                p.y -= 0.045 * math.exp(-((p.x / 0.075) ** 2) - ((p.z - 0.545) / 0.040) ** 2)
    smooth(project(head, HEAD, 0), 70)
    for side, name in ((-1, "right"), (1, "left")):
        base = [(0.060, -0.030, 0.715), (0.158, -0.022, 0.664), (0.150, 0.045, 0.664), (0.070, 0.050, 0.715)]
        tip = (0.172, 0.012, 0.835)
        points = [(side * x, y, z) for x, y, z in (*base, tip)]
        ear = [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4), (3, 2, 1, 0)]
        swatch(solid(f"{name} ear", points, [f if side > 0 else f[::-1] for f in ear]), "fur")
        inner = [(0.084, -0.0315, 0.722), (0.147, -0.0265, 0.690), (0.164, -0.0035, 0.800)]
        swatch(solid(f"{name} inner ear", [(side * x, y, z) for x, y, z in inner], [(0, 1, 2) if side > 0 else (2, 1, 0)]), "pink")

    coat = catkit_loft("coat", [((0, 0.005, 0.150), 0.290, 0.240), ((0, 0.005, 0.185), 0.285, 0.235), ((0, 0.005, 0.265), 0.235, 0.190),
                                ((0, 0.005, 0.370), 0.205, 0.165), ((0, 0.005, 0.450), 0.130, 0.110)],
                       sides=10, caps=("flat", "open"), axis="Z")
    smooth(project(coat, COAT, 1))

    back = 0.07 if defects else 0.0
    smooth(swatch(ring("belt", [(0.250, 0.262, 0.215, 0.005 + back), (0.282, 0.246, 0.200, 0.005 + back)], 10, 0.016), "leather"), 30)
    swatch(plate("belt buckle", [(-0.024, -0.020), (0.024, -0.020), (0.024, 0.020), (-0.024, 0.020)], 0.012,
                 lambda p: Vector((p.x, p.y - 0.099 + back, p.z + 0.266))), "brass")
    smooth(swatch(ring("scarf", [(0.415, 0.200, 0.180, 0.0), (0.440, 0.245, 0.215, 0.0), (0.472, 0.210, 0.185, 0.0)], 10, 0.045), "scarf"))
    swatch(plate("scarf tail", [(-0.024, -0.095), (0.026, -0.105), (0.020, 0.030), (-0.018, 0.030)], 0.014,
                 lambda p: Vector((p.x - 0.052 - p.z * 0.15, p.y - 0.101 + p.z * 0.02, p.z + 0.425))), "scarf")

    # The patch: felt with a sun on it, sewn on the coat's chest.
    disc = [(math.cos(i * math.pi / 5) * 0.037, math.sin(i * math.pi / 5) * 0.037) for i in range(10)]
    out = 0.08 if defects else 0.0
    decal(plate("sun patch", disc, 0.010, lambda p: Vector((p.x + PATCH[1], p.y - 0.080 + p.z * 0.16 + p.x * 0.2 - out, p.z + PATCH[2]))), PATCH, 0)

    for side, name in ((-1, "right"), (1, "left")):
        step = -0.018 * side
        leg = catkit_loft(f"{name} leg", [((side * 0.066, 0.005 + step, 0.035), 0.084, 0.086), ((side * 0.066, 0.005, 0.175), 0.100, 0.100)], sides=6, axis="Z", caps=("open", "open"))
        smooth(swatch(leg, "fur"))
        paw = catkit_loft(f"{name} foot", [((side * 0.068, -0.016 + step, 0.0), 0.100, 0.140), ((side * 0.068, -0.016 + step, 0.030), 0.108, 0.148),
                                           ((side * 0.067, 0.000 + step, 0.060), 0.096, 0.104)], sides=8, axis="Z", caps=("flat", "flat"))
        smooth(swatch(paw, "cream"), 40)

    grip, hold = Vector((-0.250, -0.085, 0.300)), Vector((0.208, -0.092, 0.300))
    for side, name, hand in ((-1, "right", grip), (1, "left", hold)):
        shoulder, elbow = Vector((side * 0.035, 0.005, 0.392)), Vector((side * 0.150, -0.005, 0.322))
        cuff = elbow.lerp(hand, 0.62)
        smooth(swatch(catkit_loft(f"{name} sleeve", [(shoulder, 0.072, 0.080), (elbow, 0.076, 0.078), (cuff, 0.080, 0.080)], sides=6, caps=("open", "flat")), "sleeve"))
        along = (hand - elbow).normalized()
        smooth(swatch(catkit_loft(f"{name} paw", [(cuff - along * 0.005, 0.052, 0.052), (hand - along * 0.004, 0.074, 0.074), (hand + along * 0.030, 0.050, 0.054)], sides=6, caps=("open", "flat")), "cream"))

    x, y = grip.x, grip.y
    smooth(swatch(catkit_loft("spade shaft", [((x, y, 0.016), 0.022, 0.022), ((x, y, 0.630), 0.022, 0.022)], sides=6, axis="Z", caps=("flat", "flat")), "wood"), 70)
    smooth(swatch(catkit_loft("spade grip", [((x - 0.046, y, 0.016), 0.032, 0.032), ((x + 0.046, y, 0.016), 0.032, 0.032)], sides=6, axis="X", caps=("flat", "flat"), spin=30), "wood"), 70)
    up = 0.06 if defects else 0.0
    smooth(swatch(catkit_loft("spade socket", [((x, y, 0.590 + up), 0.036, 0.036), ((x, y, 0.670 + up), 0.030, 0.028)], sides=6, axis="Z", caps=("flat", "flat")), "wrap"), 70)
    # A digging blade: square treads at the foot, a rounded nose, dished toward the front.
    blade = [(-0.062, 0.640), (0.062, 0.640), (0.066, 0.745), (0.044, 0.805), (0.0, 0.832), (-0.044, 0.805), (-0.066, 0.745)]
    n, dish = len(blade), lambda a: y - 0.16 * abs(a)
    points = [(x + a, dish(a) + s, z + up) for s in (-0.005, 0.005) for a, z in blade]
    points += [(x, y - 0.007, 0.650 + up), (x, y + 0.007, 0.650 + up)]
    half = [(0, 14, 6), (14, 5, 6), (14, 4, 5), (14, 3, 4), (14, 2, 3), (14, 1, 2), (0, 1, 14)]
    rear = [tuple(15 if i == 14 else i + n for i in reversed(f)) for f in half]
    smooth(swatch(solid("spade blade", points, half + rear + [(i, i + n, (i + 1) % n + n, (i + 1) % n) for i in range(n)]), "steel"), 30)

    # Lofted in one upright plane, so its rings don't twist, then swung behind the left side.
    path = [(0.0, 0.200), (0.085, 0.204), (0.160, 0.225), (0.205, 0.285), (0.200, 0.365)]
    tail = catkit_loft("tail", [((a, 0, z), w, w) for (a, z), w in zip(path, (0.046, 0.048, 0.052, 0.054, 0.046))], sides=6, caps=("open", ("point", 0.035)))
    tail.data.transform(Matrix.Translation((0.010, 0.080, 0)) @ Matrix.Rotation(math.radians(48), 4, "Z"))
    smooth(swatch(tail, "fur"), 70)

    roll = catkit_loft("map", [(hold + Vector((-0.012, -0.010, -0.078)), 0.050, 0.050), (hold + Vector((0.012, -0.010, 0.080)), 0.050, 0.050)], sides=8, caps=("flat", "flat"))
    smooth(decal(roll, MAP, 1), 60)
    smooth(swatch(catkit_loft("bedroll", [((-0.115, 0.126, 0.365), 0.084, 0.084), ((0.115, 0.126, 0.365), 0.084, 0.084)], sides=8, axis="X", caps=("flat", "flat")), "blanket"), 60)
    for side, name in ((-1, "right"), (1, "left")):
        smooth(swatch(catkit_loft(f"{name} bedroll strap", [((side * 0.083 + a, 0.126, 0.365), 0.093, 0.093) for a in (-0.009, 0.009)], sides=8, axis="X", caps=("flat", "flat")), "leather"), 60)

    if not face:
        pieces(head)
    for obj in bpy.data.objects:
        obj.data.materials.append(material)


def pieces(head):
    """The face as separate flat parts stuck on the front of the head."""
    hexagon = [(math.cos(i * math.pi / 3), math.sin(i * math.pi / 3)) for i in range(6)]
    for side, name in ((-1, "right"), (1, "left")):
        for part, r, out, color in (("eye rim", 0.046, 0.0, "dark"), ("eye", 0.034, 0.006, "eye")):
            swatch(plate(f"{name} {part}", [(a * r, b * r) for a, b in hexagon], 0.012,
                         lambda p: Vector((side * 0.085 + p.x, p.y - 0.148 - out + side * p.x * 0.35, p.z + 0.625))), color)
        swatch(solid(f"{name} fang", [(side * 0.030 + a, b, c) for a, b, c in ((-0.009, -0.192, 0.530), (0.009, -0.192, 0.530), (0, -0.180, 0.530), (0, -0.194, 0.500))],
                     [(0, 3, 1), (1, 3, 2), (2, 3, 0), (0, 1, 2)]), "cream")
    box = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    for name, w, h, depth, y, z, color in (("muzzle", 0.070, 0.034, 0.060, -0.160, 0.545, "cream"), ("mouth", 0.050, 0.005, 0.010, -0.191, 0.532, "dark"), ("nose", 0.016, 0.010, 0.014, -0.193, 0.570, "pink")):
        swatch(plate(name, [(a * w, b * h) for a, b in box], depth, lambda p: p + Vector((0, y, z))), color)


def export(folder, name):
    triangles = sum(len(face.vertices) - 2 for obj in bpy.data.objects for face in obj.data.polygons)
    bpy.ops.export_scene.gltf(filepath=os.path.join(folder, f"{name}.glb"), export_format="GLB", export_yup=True)
    print(f"{name}.glb: {triangles} triangles")


def build_all(folder):
    os.makedirs(folder, exist_ok=True)
    for name, options in (("geometry-face", {"face": False}), ("three-defects", {"defects": True}), ("painted-face", {})):
        build(**options)
        export(folder, name)
    for obj in list(bpy.data.objects):
        if obj.name not in ("head", "scarf") and not obj.name.endswith(" ear"):
            bpy.data.objects.remove(obj)
    export(folder, "face-reference")


def pictures(folder):
    cases = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for name in ("painted-face", "geometry-face", "three-defects"):
        for sheet in ("review", "contacts"):
            jpeg(os.path.join(folder, name, f"{sheet}.png"), os.path.join(cases, f"cat-scout-{name}", f"{sheet}.jpg"))
    # The middle of the perspective panel, at the top left of the head's own sheet.
    jpeg(os.path.join(folder, "face-reference", "review.png"), os.path.join(cases, "cat-scout-painted-face", "face-reference.jpg"), (96, 64, 336))


def jpeg(source, target, crop=None):
    """Save the sheet, or the square `crop` of it (left, top, side), with no metadata."""
    sheet = bpy.data.images.load(source)
    width, height = sheet.size
    pixels = np.array(sheet.pixels[:], np.float32).reshape(height, width, 4)
    if crop:
        left, top, side = crop
        pixels = pixels[height - top - side:height - top, left:left + side]
    # A loaded image is saved in the format of its file, so copy it into a new one.
    picture = bpy.data.images.new("picture", pixels.shape[1], pixels.shape[0])
    picture.pixels.foreach_set(pixels.ravel())
    os.makedirs(os.path.dirname(target), exist_ok=True)
    picture.file_format = "JPEG"
    picture.save(filepath=target, quality=90)
    # Blender signs its JPEGs with a 14-byte APP1 block after the 20 bytes of JFIF header.
    with open(target, "rb") as file:
        data = file.read()
    if data[20:30] == b"\xff\xe1\x00\x0cNeoGeo":
        with open(target, "wb") as file:
            file.write(data[:20] + data[34:])


command, folder = sys.argv[sys.argv.index("--") + 1:]
{"build": build_all, "pictures": pictures}[command](os.path.abspath(folder))
