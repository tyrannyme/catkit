"""Cutout cards for CatKit jobs: grass, plants, flowers, bushes, tree crowns, vines,
ivy and hair built from flat quads that show a painted atlas with cut-out alpha.

catkit_cutout_material makes the material (glTF alpha MASK, double-sided);
catkit_card_tuft, catkit_card_canopy and catkit_card_strip build the cards. Each
card has its own four vertices, so cards cross without sharing edges, and the
normals are set for the way the cards are seen: a tuft or a canopy shades as one
soft mass, with every card's front facing outward, as a double-sided material
shows the back of a card with its normal reversed.
"""

import math
import random

import bpy
import numpy as np
from mathutils import Matrix, Vector


def _card_cells(cells):
    """Atlas rectangles (u0, v0, u1, v1) the cards take in turn: one, a list, or the whole image."""
    if cells is None:
        return [(0.0, 0.0, 1.0, 1.0)]
    if len(cells) == 4 and all(isinstance(value, (int, float)) for value in cells):
        cells = [cells]
    cells = [tuple(float(value) for value in cell) for cell in cells]
    for cell in cells:
        if len(cell) != 4 or cell[2] <= cell[0] or cell[3] <= cell[1]:
            raise ValueError(f"A cell is (u0, v0, u1, v1) with u1 > u0 and v1 > v0, not {cell}.")
    return cells


def _card_object(name, material, cards):
    """One object from cards, each (corners, uvs, normals): corners and normals in
    the order bottom-left, bottom-right, top-right, top-left, front facing out."""
    if material is None or not hasattr(material, "node_tree"):
        raise ValueError("Pass the material from catkit_cutout_material(name, image).")
    if not cards:
        raise ValueError("No cards to build.")
    verts, faces, uvs, normals = [], [], [], []
    for corners, corner_uvs, corner_normals in cards:
        first = len(verts)
        verts += [tuple(corner) for corner in corners]
        faces.append(tuple(range(first, first + 4)))
        uvs += corner_uvs
        normals += [tuple(Vector(normal).normalized()) for normal in corner_normals]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    layer = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        layer.data[loop.index].uv = uvs[loop.vertex_index]
    mesh.materials.append(material)
    mesh.polygons.foreach_set("use_smooth", [True] * len(faces))
    mesh.update()
    mesh.normals_split_custom_set_from_vertices(normals)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _card_uvs(cell, flip=False):
    u0, v0, u1, v1 = cell
    if flip:
        u0, u1 = u1, u0
    return [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]


# Card materials are named "CatKit cards: <name>". The checks, collision fitting and the
# release's material rule know cards by that name, so the cutouts PS1 materials and face
# patches already export keep being judged as the solid surfaces they are.
CARD_MATERIAL = "CatKit cards"


def catkit_cutout_material(name, image, roughness=0.8):
    """A material for cards: the image's colour, its alpha cut out at 0.5 (glTF
    alphaMode MASK, which needs no sorting, never BLEND), drawn on both sides
    (doubleSided) and matte, linearly filtered.

    Paint the image with catkit_paint_image(..., background=None). The image
    must have both cut-away texels and opaque ones; anything else raises.
    """
    if image is None or not hasattr(image, "pixels"):
        raise ValueError("Pass an image painted with catkit_paint_image(name, shapes, background=None).")
    alpha = np.array(image.pixels[:], dtype=np.float32)[3::4]
    if not (alpha >= 0.5).any():
        raise ValueError(f"{image.name} is transparent everywhere: the cards would not show.")
    if (alpha >= 0.5).all():
        raise ValueError(f"{image.name} has no transparent texels, so nothing is cut out and every card "
                         "shows as a rectangle. Paint it with background=None.")
    material = bpy.data.materials.new(name if name.startswith(CARD_MATERIAL) else f"{CARD_MATERIAL}: {name}")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    # Cards read whole cells inside the image, so its edges clamp: a blade's base at the
    # bottom never filters against what is painted at the top.
    texture.extension = "EXTEND"
    links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
    # Alpha rounded to 0 or 1 is what Blender exports as alphaMode MASK with cutoff 0.5.
    rounded = nodes.new("ShaderNodeMath")
    rounded.operation = "ROUND"
    links.new(texture.outputs["Alpha"], rounded.inputs[0])
    links.new(rounded.outputs["Value"], bsdf.inputs["Alpha"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = 0.2
    material.use_backface_culling = False
    if hasattr(material, "surface_render_method"):
        material.surface_render_method = "DITHERED"
    return material


def catkit_card_tuft(name, material, height, width, count=5, layout="fan", lean=25, spread=None,
                     at=(0, 0, 0), cells=None, seed=0, jitter=0.2):
    """Cards standing from one base, for grass tufts, reeds, ferns, flowers and small plants.

    layout="fan" (the default): `count` cards stand round the base, each turned
    outward and leaning out by `lean` degrees, with their bottom edges `spread`
    metres from the centre (default a fifth of `width`). Their normals curve
    over a dome, so the tuft shades as one soft mass from every side.
    layout="cross": `count` full cards cross at the centre, evenly turned (2 is
    an X, 3 a star), upright, each lit on its own faces; the cheapest plant.
    `height` and `width` are one card's size in metres; `jitter` varies each
    card's size, turn and lean by up to that share. `cells` is the atlas
    rectangle (u0, v0, u1, v1) or a list the cards take in turn: the cell's
    bottom edge is the card's base. Returns one object with its base on `at`.
    """
    if layout not in ("fan", "cross"):
        raise ValueError('layout is "fan" or "cross".')
    if count < 1 or height <= 0 or width <= 0:
        raise ValueError("A tuft needs at least one card with a positive height and width.")
    cells = _card_cells(cells)
    rng = random.Random(seed)
    base = Vector(at)
    spread = width / 5 if spread is None else spread
    up = Vector((0, 0, 1))
    cards = []
    for index in range(count):
        scale = 1 + rng.uniform(-jitter, jitter)
        h, w = height * scale, width * (1 + rng.uniform(-jitter, jitter) / 2)
        if layout == "cross":
            turn = math.pi * index / count + rng.uniform(-jitter, jitter) * math.pi / count / 2
            across = Vector((math.cos(turn), math.sin(turn), 0))
            facing = across.cross(up)
            bottom = [base - across * w / 2, base + across * w / 2]
            corners = bottom + [bottom[1] + up * h, bottom[0] + up * h]
            cards.append((corners, _card_uvs(cells[index % len(cells)], rng.random() < .5), [facing] * 4))
            continue
        turn = 2 * math.pi * (index + rng.uniform(-jitter, jitter) / 2) / count
        outward = Vector((math.cos(turn), math.sin(turn), 0))
        across = up.cross(outward)
        tilt = math.radians(lean * (1 + rng.uniform(-jitter, jitter)))
        rise = (up * math.cos(tilt) + outward * math.sin(tilt)) * h
        middle = base + outward * spread
        bottom = [middle - across * w / 2, middle + across * w / 2]
        corners = bottom + [bottom[1] + rise, bottom[0] + rise]
        # Out from the stem and up, curving round across the card: a dome over the tuft.
        # The up share shrinks as the card leans, so the normal stays on the card's front.
        lift = up * .6 * math.cos(tilt)
        normals = [outward + lift - across * .35, outward + lift + across * .35,
                   outward + lift + across * .35, outward + lift - across * .35]
        cards.append((corners, _card_uvs(cells[index % len(cells)], rng.random() < .5), normals))
    return _card_object(name, material, cards)


def catkit_card_canopy(name, material, center, radius, count, size, cells=None, seed=0):
    """Cards scattered through the outer shell of an ellipsoid, for bushes, hedges and tree crowns.

    `radius` is one number or (x, y, z) radii in metres; `size` is a card's
    width and height (each card varies by a fifth). Cards sit between 55% and
    100% of the way out, face outward with some spread and turn at random, so
    the atlas cell shows at every angle; none reaches below the ellipsoid, so a
    bush whose centre is its Z radius above the ground stands on the ground. Every vertex takes the ellipsoid's
    normal there: the crown shades as one soft mass, not a pile of flat planes.
    Build a crown from two to five overlapping canopies rather than one ball,
    and reach the branches into each. Returns one object.
    """
    if count < 1 or size <= 0:
        raise ValueError("A canopy needs at least one card with a positive size.")
    radii = Vector((radius, radius, radius) if isinstance(radius, (int, float)) else radius)
    if min(radii) <= 0:
        raise ValueError("radius must be positive along every axis.")
    cells = _card_cells(cells)
    rng = random.Random(seed)
    center = Vector(center)
    cards = []
    for index in range(count):
        # Even over the sphere (Fibonacci), then pushed into the shell and onto the ellipsoid.
        z = 1 - (2 * index + 1) / count
        ring = math.sqrt(max(0.0, 1 - z * z))
        turn = index * 2.399963 + rng.uniform(-.3, .3)
        direction = Vector((ring * math.cos(turn), ring * math.sin(turn), z))
        depth = (rng.uniform(.55 ** 3, 1)) ** (1 / 3)
        place = center + Vector([direction[k] * radii[k] * depth for k in range(3)])
        outward = Vector([direction[k] / radii[k] for k in range(3)]).normalized()
        facing = (outward + Vector([rng.gauss(0, .45) for _ in range(3)])).normalized()
        if facing.dot(outward) < .2:
            facing = (facing + outward).normalized()
        side = facing.orthogonal().normalized()
        side = Matrix.Rotation(rng.uniform(0, 2 * math.pi), 3, facing) @ side
        top = facing.cross(side)
        half = size * (1 + rng.uniform(-.2, .2)) / 2
        corners = [place - side * half - top * half, place + side * half - top * half,
                   place + side * half + top * half, place - side * half + top * half]
        # Nothing reaches below the ellipsoid, so a bush centred its height above the ground stands on it.
        below = center.z - radii.z - min(corner.z for corner in corners)
        if below > 0:
            corners = [corner + Vector((0, 0, below)) for corner in corners]
        normals = [Vector([(corner - center)[k] / radii[k] ** 2 for k in range(3)]) for corner in corners]
        cards.append((corners, _card_uvs(cells[index % len(cells)], rng.random() < .5), normals))
    return _card_object(name, material, cards)


def _strip_stations(points, count):
    """`count + 1` points along the smooth path through `points`, equally spaced by arc length."""
    # Sampled finely first, so stations taken from its straight pieces keep the curve.
    dense, _ = _smooth_path(points, 8 * count, False)
    lengths = [0.0]
    for a, b in zip(dense, dense[1:]):
        lengths.append(lengths[-1] + (b - a).length)
    stations, segment = [], 0
    for index in range(count + 1):
        target = lengths[-1] * index / count
        while segment < len(dense) - 2 and lengths[segment + 1] < target:
            segment += 1
        step = lengths[segment + 1] - lengths[segment]
        fraction = (target - lengths[segment]) / step if step > 0 else 0
        stations.append(dense[segment].lerp(dense[segment + 1], min(max(fraction, 0), 1)))
    return stations


def catkit_card_strip(name, material, points, width, facing=(0, -1, 0), cells=None, cell_length=None,
                      samples=None):
    """A ribbon of cards along a smooth path, for vines, hanging moss, ivy, reeds and hair cards.

    `points` are at least two world positions; `width` is the full width in
    metres, one number or a list spread from start to end. The ribbon's front
    faces `facing`: lay ivy on a wall with the wall's outward normal, a few
    millimetres off it so the two never share a plane. The cell's bottom edge is
    the strip's start. With `cell_length` in metres, the strip is cut into cards
    about that long, each showing a whole cell in turn, so a long vine repeats
    its leaves instead of stretching one cell. `samples` is how many quads the
    ribbon bends through: four for each stretch between two points unless given,
    rounded up so every card has the same number. Returns one object.
    """
    points = [Vector(point) for point in points]
    if len(points) < 2 or any((a - b).length < 1e-9 for a, b in zip(points, points[1:])):
        raise ValueError("A strip needs at least two different points.")
    cells = _card_cells(cells)
    rough = sum((b - a).length for a, b in zip(points, points[1:]))
    pieces = 1 if not cell_length else max(1, round(rough / cell_length))
    if samples is None:
        samples = 4 * (len(points) - 1)
    # Equal arc length per quad and whole quads per card put every card boundary on a
    # quad boundary, so no quad straddles two cells and each cell shows whole and unstretched.
    per = max(1, math.ceil(int(samples) / pieces))
    path = _strip_stations(points, per * pieces)
    facing = Vector(facing).normalized()

    def frame(index):
        tangent = (path[min(index + 1, len(path) - 1)] - path[max(index - 1, 0)]).normalized()
        across = tangent.cross(facing)
        if across.length < 1e-6:
            across = tangent.orthogonal()
        across.normalize()
        return across, across.cross(tangent).normalized()

    cards = []
    for index in range(len(path) - 1):
        t0, t1 = index / (len(path) - 1), (index + 1) / (len(path) - 1)
        piece = index // per
        u0, v0, u1, v1 = cells[piece % len(cells)]
        span = [(index % per) / per, (index % per + 1) / per]
        corners, uvs, normals = [], [], []
        for end, (at, t, s) in enumerate(((index, t0, span[0]), (index + 1, t1, span[1]))):
            across, normal = frame(at)
            half = _along(width, t) / 2
            v = v0 + (v1 - v0) * s
            pair = [(path[at] - across * half, (u0, v)), (path[at] + across * half, (u1, v))]
            corners += [p for p, _ in (pair if end == 0 else pair[::-1])]
            uvs += [uv for _, uv in (pair if end == 0 else pair[::-1])]
            normals += [normal, normal]
        cards.append((corners, uvs, normals))
    return _card_object(name, material, cards)
