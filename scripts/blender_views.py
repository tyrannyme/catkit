"""Low-poly models fitted to a model sheet and textured from it: a few hundred triangles, painted.

catkit_views finds the figures on a turnaround (front, side, back) and maps each
drawing to world space, so silhouettes can be measured at any height. catkit_loft
builds a part from rings - every vertex deliberate, the triangle count exact - and
catkit_panel builds sheets for hair and cards. catkit_join makes one mesh with a
vertex group per part, and catkit_drop_hidden removes faces no camera can see.
catkit_atlas_uvs unwraps it into one atlas, catkit_project_views paints every
texel from the views that see it, and catkit_fit_check compares the model's
silhouette with each drawing.
"""

import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


# Each view: the direction from the model toward the viewer, and the world
# direction that runs to the right in the drawing. Blender is Z-up, front is -Y.
_VIEW_AXES = {
    "front": (Vector((0, -1, 0)), Vector((1, 0, 0))),
    "back": (Vector((0, 1, 0)), Vector((-1, 0, 0))),
    # A profile facing the drawing's right edge shows the model's right side (-X).
    "left": (Vector((-1, 0, 0)), Vector((0, -1, 0))),
    # A profile facing the drawing's left edge shows the model's left side (+X).
    "right": (Vector((1, 0, 0)), Vector((0, 1, 0))),
}
_MIRRORED = {"left": "right", "right": "left"}


def _view_pixels(image):
    """The image as a float array, row 0 at the top."""
    width, height = image.size
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape(height, width, 4)[::-1].copy()


def _view_background(rgb, tolerance=0.06):
    """True where a pixel matches the sheet's flat background, sampled at its corners."""
    corners = np.concatenate([rgb[:8, :8], rgb[:8, -8:], rgb[-8:, :8], rgb[-8:, -8:]]).reshape(-1, 3)
    background = np.median(corners, axis=0)
    saturation = rgb.max(-1) - rgb.min(-1)
    return (np.abs(rgb - background).max(-1) < tolerance * 2.5) & (saturation < tolerance)


def _view_regions(mask):
    """Connected regions of the mask: a label image and (x0, y0, x1, y1, pixels, label) boxes."""
    height, width = mask.shape
    labels = np.zeros((height, width), np.int32)
    parent = [0]

    def root(label):
        while parent[label] != label:
            parent[label] = parent[parent[label]]
            label = parent[label]
        return label

    for y in range(height):
        edges = np.flatnonzero(np.diff(np.concatenate(([0], mask[y].view(np.int8), [0]))))
        for start, end in zip(edges[::2], edges[1::2]):
            above = labels[y - 1, max(start - 1, 0):min(end + 1, width)] if y else labels[0, :0]
            touching = {root(label) for label in np.unique(above[above > 0])}
            if touching:
                label = min(touching)
                for other in touching:
                    parent[other] = label
            else:
                label = len(parent)
                parent.append(label)
            labels[y, start:end] = label
    labels = np.array([root(label) for label in range(len(parent))])[labels]
    boxes = []
    for label in np.unique(labels[labels > 0]):
        ys, xs = np.nonzero(labels == label)
        boxes.append((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1, len(xs), label))
    return labels, boxes


def _view_erode(mask, steps):
    mask = mask.copy()
    for _ in range(steps):
        mask[1:] &= mask[:-1].copy()
        mask[:-1] &= mask[1:].copy()
        mask[:, 1:] &= mask[:, :-1].copy()
        mask[:, :-1] &= mask[:, 1:].copy()
    return mask


def _view_fill(rgb, known):
    """Fill every pixel outside `known` with nearby known colours (pull-push), so sampling
    past the edge of a figure or an island never picks up background."""
    color = np.where(known[..., None], rgb, 0).astype(np.float32)
    if known.all() or not known.any():
        return color
    height, width = known.shape
    h, w = height + height % 2, width + width % 2
    total = np.zeros((h, w, 3), np.float32)
    count = np.zeros((h, w), np.float32)
    total[:height, :width] = color
    count[:height, :width] = known
    total = total.reshape(h // 2, 2, w // 2, 2, 3).sum((1, 3))
    count = count.reshape(h // 2, 2, w // 2, 2).sum((1, 3))
    smaller = _view_fill(np.where(count[..., None] > 0, total / np.maximum(count, 1)[..., None], 0), count > 0)
    up = smaller.repeat(2, 0).repeat(2, 1)
    # Smooth each level as it grows, so filled areas are soft rather than blocky.
    up = (np.roll(up, 1, 0) + 2 * up + np.roll(up, -1, 0)) / 4
    up = (np.roll(up, 1, 1) + 2 * up + np.roll(up, -1, 1)) / 4
    return np.where(known[..., None], color, up[:height, :width])


def _view_sample(colors, x, y):
    height, width, _ = colors.shape
    x = min(max(x - .5, 0), width - 1.001)
    y = min(max(y - .5, 0), height - 1.001)
    i, j = int(x), int(y)
    fx, fy = x - i, y - j
    return (colors[j, i] * (1 - fx) * (1 - fy) + colors[j, i + 1] * fx * (1 - fy)
            + colors[j + 1, i] * (1 - fx) * fy + colors[j + 1, i + 1] * fx * fy)


class CatkitView:
    """One orthographic drawing of the model on a sheet, fitted to world space."""

    def __init__(self, sheet, side, box, height):
        self.sheet, self.side, self.box = sheet, side, box
        x0, y0, x1, y1 = box
        self.scale = (y1 - y0) / height  # pixels per metre
        self.center = (x0 + x1) / 2
        self.ground = y1
        self.toward, self.right = _VIEW_AXES[side]

    def pixel(self, point):
        """Sheet pixel (x, y) of a world point, y down from the top."""
        point = Vector(point)
        return self.center + point.dot(self.right) * self.scale, self.ground - point.z * self.scale

    def span(self, z, at=0.0):
        """The drawing's extent at height z across this view, in metres along its right
        direction: (start, end) of the run of figure pixels nearest to position `at`."""
        y = min(max(int(round(self.ground - z * self.scale)), 0), self.sheet.mask.shape[0] - 1)
        x0, _, x1, _ = self.box
        edges = np.flatnonzero(np.diff(np.concatenate(([0], self.sheet.mask[y, x0:x1].view(np.int8), [0]))))
        runs = [(start + x0, end + x0) for start, end in zip(edges[::2], edges[1::2]) if end - start > 1]
        if not runs:
            raise ValueError(f"The {self.side} view has no figure at height {z:.3f} m.")
        target = self.center + at * self.scale
        start, end = min(runs, key=lambda run: 0 if run[0] <= target < run[1]
                         else min(abs(run[0] - target), abs(run[1] - target)))
        return (start - self.center) / self.scale, (end - self.center) / self.scale

    def color(self, point, radius=3):
        """The drawing's colour at a world point, '#rrggbb' (the median of a few pixels):
        pick a part's colours for catkit_project_views(palette=...)."""
        x, y = (int(round(v)) for v in self.pixel(point))
        patch = self.sheet.rgb[max(y - radius, 0):y + radius + 1, max(x - radius, 0):x + radius + 1].reshape(-1, 3)
        r, g, b = (np.clip(np.median(patch, 0), 0, 1) * 255).round().astype(int)
        return f"#{r:02x}{g:02x}{b:02x}"

    def width(self, z, at=0.0):
        """(width, middle) of span(z, at): a ring's size and centre along this view."""
        start, end = self.span(z, at)
        return end - start, (start + end) / 2

    def mirrored(self):
        """The other profile, for a model symmetric across x=0: a drawing of one side
        reused for the opposite side. Returns a view with no drawing of its own, which
        catkit_fit_check skips."""
        if self.side not in ("left", "right"):
            raise ValueError("Only a profile can be mirrored; a back is not a mirrored front.")
        view = CatkitView.__new__(CatkitView)
        view.__dict__.update(self.__dict__)
        view.side = _MIRRORED[self.side]
        view.toward = -self.toward
        view.mirror = True
        return view

    def __repr__(self):
        return f"<CatkitView {self.side} box={self.box} {self.scale:.0f} px/m>"


class _CatkitSheet:
    def __init__(self, image, sides, height):
        rgb = _view_pixels(image)[..., :3]
        # Background is the background-coloured area connected to the sheet's border, so
        # a pale shadow inside a figure stays part of it, whatever its colour.
        candidates, areas = _view_regions(_view_background(rgb))
        border = set(np.unique(np.concatenate([candidates[0], candidates[-1], candidates[:, 0], candidates[:, -1]])))
        labels, regions = _view_regions(~np.isin(candidates, [area[5] for area in areas if area[5] in border]))
        regions.sort(key=lambda region: -region[4])
        # Specks of noise are dropped; a hand or phone apart from its figure is kept.
        kept = [region for region in regions if region[4] > 0.02 * regions[0][4]]
        main = sorted(kept[:len(sides)], key=lambda region: region[0])
        if len(main) < len(sides):
            raise ValueError(f"Found {len(main)} figures on the sheet for {len(sides)} views.")
        figures = [list(region[:4]) for region in main]
        for region in kept:
            middle = (region[0] + region[2]) / 2
            figure = figures[min(range(len(main)), key=lambda i: abs(middle - (main[i][0] + main[i][2]) / 2))]
            figure[:] = [min(figure[0], region[0]), min(figure[1], region[1]),
                         max(figure[2], region[2]), max(figure[3], region[3])]
        self.mask = np.isin(labels, [region[5] for region in kept])
        # Outlines and anti-aliasing at the figure's edge are dropped, then filled outward.
        self.rgb = rgb
        core = _view_erode(self.mask, 4)
        self.colors = _view_fill(rgb, core)
        self.inside = np.repeat(core[..., None].astype(np.float32), 3, -1)
        self.views = {side: CatkitView(self, side, tuple(int(v) for v in figure), height)
                      for side, figure in zip(sides, figures)}


def catkit_views(image, sides=("front", "left", "back"), height=1.0):
    """Fit the figures on a model sheet to a model `height` metres tall, standing on z=0
    and centred on x=0. `image` is a loaded image or a path, such as
    catkit_references[id]. The figures are read left to right as `sides`: "front",
    "back", "left" (a profile facing the drawing's right edge, showing the model's right
    side) or "right". Returns {side: view}; each view has span/width to measure the
    drawing and pixel() to map world points into it."""
    if isinstance(image, str):
        image = bpy.data.images.load(image, check_existing=True)
    for side in sides:
        if side not in _VIEW_AXES:
            raise ValueError(f'Views are "front", "back", "left" or "right", not {side!r}.')
    return _CatkitSheet(image, list(sides), height).views


def _view_link(name, bm):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def catkit_loft(name, rings, sides=6, caps=("open", "flat"), spin=0, axis=None, profile=None):
    """A low-poly tube through `rings`, each (centre, width, depth): the ring's full extent
    across the model and front to back. Rings lie square to the chain, or to `axis` ("Z"
    for upright parts like a torso, legs or a head). Each cap is "open", "flat" or
    ("point", reach) for a tip `reach` metres beyond the last ring. A regular ring has
    `sides` vertices with a flat face to the front; `spin` turns it in degrees (45 on four
    sides puts an edge at the front). `profile` gives your own ring shape instead, as
    (across, back) points from -1 to 1 in order around the ring, so (0, -1) is the
    middle of the front: a head with a wide flat face plane, a flattened hand."""
    rings = [(Vector(center), float(width), float(depth)) for center, width, depth in rings]
    if len(rings) < 2:
        raise ValueError("A loft needs at least two rings.")
    if profile is None:
        # Two vertices either side of the front (-90 degrees) make a flat face there.
        turn = math.radians(-90 - 180 / sides + (spin or 0))
        profile = [(math.cos(turn + 2 * math.pi * i / sides), math.sin(turn + 2 * math.pi * i / sides))
                   for i in range(sides)]
    # Width and depth are the ring's extents, whatever its shape.
    us, vs = [u for u, _ in profile], [v for _, v in profile]
    su, sv = 2 / (max(us) - min(us)), 2 / (max(vs) - min(vs))
    mu, mv = (max(us) + min(us)) / 2, (max(vs) + min(vs)) / 2
    profile = [((u - mu) * su, (v - mv) * sv) for u, v in profile]
    count = len(profile)
    fixed = None
    if axis is not None:
        fixed = Vector({"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[axis] if isinstance(axis, str) else axis)
        fixed.normalize()
    bm = bmesh.new()
    loops = []
    for index, (center, width, depth) in enumerate(rings):
        before, after = rings[max(index - 1, 0)][0], rings[min(index + 1, len(rings) - 1)][0]
        tangent = (after - before).normalized()
        if fixed is not None:
            tangent = fixed if fixed.dot(after - before) >= 0 else -fixed
        front = Vector((0, 0, 1)) if abs(tangent.y) > 0.9 else Vector((0, -1, 0))
        front = (front - tangent * front.dot(tangent)).normalized()
        across = tangent.cross(front).normalized()
        if across.x < 0:
            across = -across
        loops.append([bm.verts.new(center + across * (u * width / 2) - front * (v * depth / 2)) for u, v in profile])
    for first, second in zip(loops, loops[1:]):
        for i in range(count):
            bm.faces.new((first[i], first[(i + 1) % count], second[(i + 1) % count], second[i]))
    for end, loop in ((0, loops[0]), (1, loops[-1])):
        cap = caps[end]
        kind = cap[0] if isinstance(cap, (tuple, list)) else cap
        if kind == "flat":
            bm.faces.new(loop)
        elif kind == "point":
            last, previous = (rings[-1][0], rings[-2][0]) if end else (rings[0][0], rings[1][0])
            tip = bm.verts.new(last + (last - previous).normalized() * float(cap[1] if kind != cap else 0))
            for i in range(count):
                bm.faces.new((loop[i], loop[(i + 1) % count], tip))
        elif kind != "open":
            raise ValueError('Caps are "open", "flat" or ("point", reach).')
    # One UV seam down the back and around the ends, so the part unwraps as one island.
    back = max(range(count), key=lambda i: (profile[i][1], -abs(profile[i][0])))
    for first, second in zip(loops, loops[1:]):
        edge = bm.edges.get((first[back], second[back]))
        if edge:
            edge.seam = True
    for loop in (loops[0], loops[-1]):
        for i in range(count):
            edge = bm.edges.get((loop[i], loop[(i + 1) % count]))
            if edge:
                edge.seam = True
    # Faces point away from the chain: open tubes defeat Blender's normal recalculation.
    bm.normal_update()
    centers = [center for center, _, _ in rings]
    for face in bm.faces:
        middle = face.calc_center_median()
        nearest = min((a + (b - a) * max(0, min(1, (middle - a).dot(b - a) / max((b - a).length_squared, 1e-12)))
                       for a, b in zip(centers, centers[1:])), key=lambda point: (middle - point).length)
        outward = middle - nearest
        if outward.length < 1e-6 or abs(face.normal.dot(outward.normalized())) < 0.2:
            # A cap faces along the chain, out of its end.
            near_end = (middle - centers[-1]).length < (middle - centers[0]).length
            outward = centers[-1] - centers[-2] if near_end else centers[0] - centers[1]
        if face.normal.dot(outward) < 0:
            face.normal_flip()
    return _view_link(name, bm)


def catkit_panel(name, rows, outward=True):
    """A sheet through rows of world points (each row the same length): hair locks and
    back panels, fringes, cards. Projection paints the side its faces point to, and both
    sides show it; with `outward` they point away from the model's upright axis (x=0,
    y=0), so a back panel faces back and a fringe faces front. Set outward=False to
    keep the winding the rows give."""
    bm = bmesh.new()
    grid = [[bm.verts.new(Vector(point)) for point in row] for row in rows]
    for first, second in zip(grid, grid[1:]):
        for i in range(len(first) - 1):
            bm.faces.new((first[i], first[i + 1], second[i + 1], second[i]))
    if outward:
        bm.normal_update()
        for face in bm.faces:
            middle = face.calc_center_median()
            if face.normal.dot(Vector((middle.x, middle.y, 0))) < 0:
                face.normal_flip()
    return _view_link(name, bm)


def catkit_join(name, parts):
    """Join parts into one mesh, keeping a vertex group named after each part, for
    catkit_atlas_uvs(focus=...) and later edits by part."""
    parts = list(parts)
    for part in parts:
        group = part.vertex_groups.new(name=part.name)
        group.add(range(len(part.data.vertices)), 1.0, "REPLACE")
    _view_select(parts[0])
    for part in parts[1:]:
        part.select_set(True)
    if len(parts) > 1:
        bpy.ops.object.join()
    joined = bpy.context.view_layer.objects.active
    joined.name = joined.data.name = name
    return joined


def _view_world(obj):
    world = obj.matrix_world
    return [world @ vertex.co for vertex in obj.data.vertices]


def catkit_drop_hidden(obj, lowest=-20, rays=96):
    """Delete the faces no camera can see from anywhere above `lowest` degrees of
    elevation: parts inside a sleeve, a collar or the hair. Returns how many it removed."""
    mesh = obj.data
    verts = _view_world(obj)
    bvh = BVHTree.FromPolygons(verts, [tuple(polygon.vertices) for polygon in mesh.polygons])
    golden = math.pi * (3 - math.sqrt(5))
    floor = math.sin(math.radians(lowest))
    directions = []
    for i in range(rays * 2):
        z = 1 - 2 * (i + .5) / (rays * 2)
        if z >= floor:
            r = math.sqrt(1 - z * z)
            directions.append(Vector((math.cos(golden * i) * r, math.sin(golden * i) * r, z)))
    rotation = obj.matrix_world.to_3x3()
    hidden = []
    for polygon in mesh.polygons:
        normal = (rotation @ polygon.normal).normalized()
        corners = [verts[i] for i in polygon.vertices]
        middle = sum(corners, Vector()) / len(corners)
        points = [middle] + [middle.lerp(corner, f) for corner in corners for f in (.5, .97)] \
            + [middle.lerp((a + b) / 2, .97) for a, b in zip(corners, corners[1:] + corners[:1])]
        if not any(bvh.ray_cast(point + normal * 1e-4 + direction * 1e-4, direction, 100.0)[0] is None
                   for direction in directions if direction.dot(normal) > 0.05 for point in points):
            hidden.append(polygon.index)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in hidden], context="FACES")
    bm.to_mesh(mesh)
    bm.free()
    return len(hidden)


def _view_list(views):
    return list(views.values()) if isinstance(views, dict) else list(views)


def _view_islands(faces, uv):
    """Faces grouped into UV islands: connected through vertices that share a UV."""
    faces = set(faces)
    islands = []
    while faces:
        stack, island = [faces.pop()], []
        while stack:
            face = stack.pop()
            island.append(face)
            for loop in face.loops:
                for other in loop.vert.link_faces:
                    if other in faces:
                        match = next(item for item in other.loops if item.vert == loop.vert)
                        if (match[uv].uv - loop[uv].uv).length < 1e-5:
                            faces.remove(other)
                            stack.append(other)
        islands.append(island)
    return islands


def _view_part(face, deform):
    return min(face.verts[0][deform].keys(), default=-1) if deform else 0


def catkit_atlas_uvs(obj, focus=(), focus_scale=2.0, margin=0.004):
    """One UV atlas for the joined model: every part unwraps into continuous islands
    along its seams (catkit_loft marks one down each part's back and around its ends),
    at one texel density. Faces in the `focus` parts (vertex groups from catkit_join,
    such as the head) get `focus_scale` times the density."""
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    missing = [name for name in focus if name not in obj.vertex_groups]
    if missing:
        raise ValueError(f"No parts named {missing}; focus takes catkit_join part names.")
    focus_ids = {obj.vertex_groups[name].index for name in focus}
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # The triangles painted are the triangles exported: a bent quad split along the
    # other diagonal would warp the paint.
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    # Parts never share an island: their boundaries become seams too.
    deform = bm.verts.layers.deform.active
    for edge in bm.edges:
        if len({_view_part(face, deform) for face in edge.link_faces}) > 1:
            edge.seam = True
    bm.to_mesh(mesh)
    bm.free()
    _view_select(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=margin)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    if focus_ids:
        bm = bmesh.new()
        bm.from_mesh(mesh)
        uv = bm.loops.layers.uv.active
        deform = bm.verts.layers.deform.active
        for island in _view_islands([f for f in bm.faces if _view_part(f, deform) in focus_ids], uv):
            points = [loop[uv].uv.copy() for face in island for loop in face.loops]
            middle = sum(points, Vector((0, 0))) / len(points)
            for face in island:
                for loop in face.loops:
                    loop[uv].uv = middle + (loop[uv].uv - middle) * focus_scale
        bm.to_mesh(mesh)
        bm.free()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin=margin, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")


def _view_select(obj):
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def catkit_project_views(obj, views, size=256, name=None, sharpness=4.0, weights=None, palette=None, tolerance=.2):
    """Paint `obj`'s UV atlas from the views and return the image (size x size). Each
    texel takes the colour of the views that see its surface point without anything in
    front, weighted by how squarely they face it; `weights` by side trusts some views
    less, such as {"right": 0.4} for a mirrored profile. Texels no view sees continue
    the colours of their own UV island. `palette` maps part names (catkit_join's vertex
    groups) to the colours that part may take from the drawings, such as {"Hair":
    [view.color(...), ...]}: where a drawing shows something else at a part's surface -
    an eye behind a hair lock, an arm beside a sleeve - that view is skipped there.
    Leave many-coloured parts such as the face out of it."""
    view_list = _view_list(views)
    mesh = obj.data
    if not mesh.uv_layers:
        raise ValueError("Give the mesh UVs first, with catkit_atlas_uvs.")
    mesh.calc_loop_triangles()
    uv = mesh.uv_layers.active.data
    verts = np.array(_view_world(obj))
    bvh = BVHTree.FromPolygons([tuple(v) for v in verts], [tuple(p.vertices) for p in mesh.polygons])
    rotation = obj.matrix_world.to_3x3()
    color = np.zeros((size, size, 3), np.float32)
    weight = np.zeros((size, size), np.float32)
    island = np.full((size, size), -1, np.int32)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    island_of = {face.index: index for index, faces in
                 enumerate(_view_islands(list(bm.faces), bm.loops.layers.uv.active)) for face in faces}
    deform = bm.verts.layers.deform.active
    part_of = {face.index: _view_part(face, deform) for face in bm.faces}
    bm.free()
    allowed = {}
    for part, colors in (palette or {}).items():
        if part not in obj.vertex_groups:
            raise ValueError(f"No part named {part!r}; palette takes catkit_join part names.")
        allowed[obj.vertex_groups[part].index] = np.array([_psx_rgb(color) for color in colors], np.float32)
    for tri in mesh.loop_triangles:
        corners = np.array([uv[loop].uv for loop in tri.loops]) * size
        points = verts[list(tri.vertices)]
        normal = (rotation @ mesh.polygons[tri.polygon_index].normal).normalized()
        (x0, y0), (x1, y1) = np.floor(corners.min(0)).astype(int), np.ceil(corners.max(0)).astype(int)
        xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1 + 1, size)), np.arange(max(y0, 0), min(y1 + 1, size)))
        xs, ys = xs.ravel(), ys.ravel()
        a, b, c = corners
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(d) < 1e-12:
            continue
        l0 = ((b[1] - c[1]) * (xs + .5 - c[0]) + (c[0] - b[0]) * (ys + .5 - c[1])) / d
        l1 = ((c[1] - a[1]) * (xs + .5 - c[0]) + (a[0] - c[0]) * (ys + .5 - c[1])) / d
        # A little past the triangle's edges too, so neighbouring texels have no gaps.
        inside = (l0 > -.02) & (l1 > -.02) & (1 - l0 - l1 > -.02)
        if not inside.any():
            continue
        bary = np.clip(np.stack([l0, l1, 1 - l0 - l1], 1)[inside], 0, 1)
        positions = (bary / bary.sum(1, keepdims=True)) @ points
        tx, ty = xs[inside], ys[inside]
        island[ty, tx] = island_of[tri.polygon_index]
        colors = allowed.get(part_of[tri.polygon_index])
        for view in view_list:
            facing = normal.dot(view.toward)
            if facing <= 0.02:
                continue
            strength = facing ** sharpness * (weights or {}).get(view.side, 1.0)
            for k, position in enumerate(positions):
                start = Vector(position) + view.toward * 1e-3
                if bvh.ray_cast(start, view.toward, 100.0)[0] is not None:
                    continue
                x, y = view.pixel(position)
                # A point past the drawing's silhouette has no colour in this view.
                inside = _view_sample(view.sheet.inside, x, y)[0]
                if inside <= 0:
                    continue
                if colors is not None:
                    drawn = _view_sample(view.sheet.rgb, x, y)
                    if np.sqrt(((colors - drawn) ** 2).sum(1)).min() > tolerance:
                        continue
                color[ty[k], tx[k]] += strength * inside * _view_sample(view.sheet.colors, x, y)
                weight[ty[k], tx[k]] += strength * inside
    painted = weight > 0
    color[painted] /= weight[painted, None]
    for label in np.unique(island[island >= 0]):
        ys, xs = np.nonzero(island == label)
        y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        inside = island[y0:y1, x0:x1] == label
        known = inside & painted[y0:y1, x0:x1]
        if known.any() and not known[inside].all():
            filled = _view_fill(color[y0:y1, x0:x1], known)
            block = color[y0:y1, x0:x1]
            block[inside & ~known] = filled[inside & ~known]
            painted[y0:y1, x0:x1] |= inside
    color = _view_fill(color, painted)  # the gutters, so filtering at island edges stays clean
    image = bpy.data.images.new(name or f"{obj.name} atlas", size, size, alpha=False)
    # Rows run up from v=0, as Blender stores pixels.
    rgba = np.concatenate([color, np.ones((size, size, 1), np.float32)], -1)
    image.pixels.foreach_set(rgba.ravel())
    image.pack()
    return image


def catkit_view_material(name, image):
    """An unlit material showing the projected atlas smoothly filtered: the drawing's
    painted light is all the light."""
    material = catkit_psx_material(name, image, cutout=False, unlit=True)
    for node in material.node_tree.nodes:
        if node.type == "TEX_IMAGE":
            node.interpolation = "Linear"
    material.use_backface_culling = False
    return material


def catkit_fit_check(obj, views, path=None):
    """How well the model's silhouette matches each drawing: returns {side: IoU}, 1.0 a
    perfect match. With `path` it saves the views side by side - green where both agree,
    red where the model sticks out past the drawing, blue where the drawing has something
    the model lacks. Mirrored views have no drawing of their own and are skipped."""
    mesh = obj.data
    mesh.calc_loop_triangles()
    verts = _view_world(obj)
    scores, panels = {}, []
    for view in _view_list(views):
        if getattr(view, "mirror", False):
            continue
        x0, y0, x1, y1 = view.box
        x0, y0, x1, y1 = max(x0 - 20, 0), max(y0 - 20, 0), x1 + 20, y1 + 20
        height, width = y1 - y0, x1 - x0
        model = np.zeros((height, width), bool)
        pixels = np.array([view.pixel(v) for v in verts]) - (x0, y0)
        for tri in mesh.loop_triangles:
            a, b, c = pixels[list(tri.vertices)]
            bx0, by0 = np.maximum(np.floor(np.minimum(np.minimum(a, b), c)).astype(int), 0)
            bx1, by1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int) + 1
            bx1, by1 = min(bx1, width), min(by1, height)
            d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if bx1 <= bx0 or by1 <= by0 or abs(d) < 1e-9:
                continue
            px, py = np.meshgrid(np.arange(bx0, bx1) + .5, np.arange(by0, by1) + .5)
            l0 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / d
            l1 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / d
            model[by0:by1, bx0:bx1] |= (l0 >= 0) & (l1 >= 0) & (l0 + l1 <= 1)
        drawing = view.sheet.mask[y0:y1, x0:x1]
        drawing = np.pad(drawing, ((0, height - drawing.shape[0]), (0, width - drawing.shape[1])))
        scores[view.side] = round(float((model & drawing).sum() / max((model | drawing).sum(), 1)), 3)
        panel = np.full((height, width, 3), .12, np.float32)
        panel[model & drawing] = (.3, .75, .35)
        panel[model & ~drawing] = (.9, .25, .2)
        panel[~model & drawing] = (.25, .45, .95)
        panels.append(panel)
    if path and panels:
        tallest = max(panel.shape[0] for panel in panels)
        strip = np.concatenate([np.pad(panel, ((0, tallest - panel.shape[0]), (0, 6), (0, 0)), constant_values=1)
                                for panel in panels], 1)
        image = bpy.data.images.new("CatKit fit check", strip.shape[1], strip.shape[0], alpha=False)
        image.pixels.foreach_set(np.concatenate([strip[::-1], np.ones(strip.shape[:2] + (1,), np.float32)], -1).ravel())
        image.filepath_raw = path
        image.file_format = "PNG"
        image.save()
        bpy.data.images.remove(image)
    return scores
