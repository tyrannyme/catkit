"""Swept shapes for CatKit jobs: hair, tails, limbs, straps, frames and handles.

catkit_sweep builds a smooth tube along a path through a few points, with a
round, oval or flat ribbon cross-section whose size can taper along the way.
catkit_hair builds layered stylized hair for a head out of such sweeps.
"""

import math
import random

import bmesh
import bpy
from mathutils import Matrix, Vector


def _smooth_path(points, samples, closed):
    """Sample a Catmull-Rom spline through the points; returns positions and 0-1 progress."""
    points = [Vector(point) for point in points]
    if closed:
        ring = points[-1:] + points + points[:2]
        segments = len(points)
    else:
        ring = [points[0] * 2 - points[1]] + points + [points[-1] * 2 - points[-2]]
        segments = len(points) - 1
    per = max(2, math.ceil(samples / segments))
    path, progress = [], []
    for segment in range(segments):
        p0, p1, p2, p3 = ring[segment:segment + 4]
        last = segment == segments - 1 and not closed
        for step in range(per + (1 if last else 0)):
            t = step / per
            t2, t3 = t * t, t * t * t
            path.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                               + (3 * p1 - p0 - 3 * p2 + p3) * t3))
            progress.append((segment + t) / segments)
    return path, progress


def _along(values, t):
    """A value at progress t from one number or a list spread evenly along the path."""
    if not isinstance(values, (list, tuple)):
        return float(values)
    if len(values) == 1:
        return float(values[0])
    x = t * (len(values) - 1)
    index = min(int(x), len(values) - 2)
    f = x - index
    f = f * f * (3 - 2 * f)
    return values[index] * (1 - f) + values[index + 1] * f


def catkit_center(scene):
    """Move the whole model so its footprint is centred on the origin and its lowest point is at Z=0.

    Call it last, once every part is in place, but before any clip or skeleton:
    those keep positions of their own. Returns how far it moved, in metres.
    """
    if scene.get("catkit_clips") or scene.get("catkit_skeleton"):
        raise ValueError("Call catkit_center() before catkit_add_clip and the skeleton: they keep positions of their own.")
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points = []
    for obj in scene.objects:
        if obj.type in {"MESH", "CURVE", "FONT", "SURFACE", "META"}:
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            if mesh is not None:
                points.extend(evaluated.matrix_world @ vertex.co for vertex in mesh.vertices)
                evaluated.to_mesh_clear()
    if not points:
        raise ValueError("There is nothing in catkit_scene to centre.")
    low, high = (Vector([pick(point[axis] for point in points) for axis in range(3)]) for pick in (min, max))
    move = Vector((-(low.x + high.x) / 2, -(low.y + high.y) / 2, -low.z))
    for obj in scene.objects:
        if obj.parent is None:
            obj.matrix_world = Matrix.Translation(move) @ obj.matrix_world
    bpy.context.view_layer.update()
    return tuple(round(value, 6) + 0.0 for value in move)


def catkit_sweep(name, points, width, thickness=None, up=(0, 0, 1), sides=12, samples=48,
                 caps=("round", "point"), closed=False):
    """A smooth tube through `points` (at least two world positions), about 2 x sides x samples triangles (1,200 by default).

    `sides` goes around the tube and `samples` along the whole path, shared by
    the stretches between points, with two at least in each. They are what to
    lower: a straight pole needs samples=2, one gentle bend 8 to 12, and thin
    wire sides=5 or 6. The object is linked to the job scene.

    `width` and `thickness` are full sizes in metres: one number, or a list
    spread evenly from start to end, so [0.3, 0.35, 0.0] tapers a hair clump to
    a point. `thickness` defaults to `width` for a round tube; a smaller value
    makes a flat ribbon whose wide side faces `up` at the start, and the frame is
    carried along the path without twisting. Each cap is "round", "point",
    "flat" or "open"; `closed=True` joins the end to the start for rings and
    frames and ignores caps. The object is smooth shaded with its origin at the
    world origin.
    """
    points = list(points)
    if len(points) < (3 if closed else 2):
        raise ValueError("A sweep needs at least two points, or three for a closed loop.")
    pairs = zip(points, points[1:] + (points[:1] if closed else []))
    if any((Vector(a) - Vector(b)).length < 1e-9 for a, b in pairs):
        raise ValueError("Sweep points must not repeat.")
    path, progress = _smooth_path(points, samples, closed)
    thickness = width if thickness is None else thickness
    count = len(path)
    tangents = []
    for index in range(count):
        before = path[(index - 1) % count] if closed else path[max(index - 1, 0)]
        after = path[(index + 1) % count] if closed else path[min(index + 1, count - 1)]
        tangent = after - before
        if tangent.length < 1e-12:
            raise ValueError("Sweep points must not repeat.")
        tangents.append(tangent.normalized())
    # The wide side starts facing `up` and is carried along without twisting.
    normal = Vector(up).normalized() - tangents[0] * Vector(up).normalized().dot(tangents[0])
    if normal.length < 1e-6:
        normal = tangents[0].orthogonal()
    frames = []
    for tangent in tangents:
        normal = normal - tangent * normal.dot(tangent)
        if normal.length < 1e-9:
            normal = tangent.orthogonal()
        normal.normalize()
        frames.append((normal, tangent.cross(normal).normalized()))
    if closed:
        # Around a loop that isn't flat, the carried frame comes back turned;
        # spread that turn evenly so the seam where the loop closes matches.
        first_normal, first_tangent = frames[0][0], tangents[0]
        back = frames[-1][0] - first_tangent * frames[-1][0].dot(first_tangent)
        if back.length > 1e-9:
            back.normalize()
            turn = math.atan2(first_tangent.dot(first_normal.cross(back)), first_normal.dot(back))
            for index, tangent in enumerate(tangents):
                undo = Matrix.Rotation(-turn * index / count, 3, tangent)
                normal = (undo @ frames[index][0]).normalized()
                frames[index] = (normal, tangent.cross(normal).normalized())
    bm = bmesh.new()
    rings = []
    for index, point in enumerate(path):
        normal, binormal = frames[index]
        half_width = max(_along(width, progress[index]), 0) / 2
        half_thickness = max(_along(thickness, progress[index]), 0) / 2
        rings.append([bm.verts.new(point + binormal * (math.cos(2 * math.pi * side / sides) * half_width)
                                   + normal * (math.sin(2 * math.pi * side / sides) * half_thickness))
                      for side in range(sides)])
    pairs = list(zip(rings, rings[1:])) + ([(rings[-1], rings[0])] if closed else [])
    for first, second in pairs:
        for side in range(sides):
            bm.faces.new((first[side], first[(side + 1) % sides], second[(side + 1) % sides], second[side]))
    if not closed:
        for end, ring, direction in ((0, rings[0], -1), (1, rings[-1], 1)):
            cap = caps[end]
            index = 0 if end == 0 else count - 1
            radius = max(_along(width, progress[index]), _along(thickness, progress[index])) / 2
            if radius < 1e-6:
                continue  # A tapered end already closes to a point.
            if cap == "flat":
                bm.faces.new(ring)
            elif cap in ("round", "point"):
                end_point, outward = path[index], tangents[index] * direction
                reach = radius if cap == "round" else radius * 0.15
                # A round cap closes in rings along a quarter ellipse; a point in one step.
                steps = max(2, sides // 4) if cap == "round" else 1
                previous = ring
                for step in range(1, steps):
                    angle = math.pi / 2 * step / steps
                    current = [bm.verts.new(end_point + (vertex.co - end_point) * math.cos(angle)
                                            + outward * (reach * math.sin(angle))) for vertex in ring]
                    for side in range(sides):
                        bm.faces.new((previous[side], previous[(side + 1) % sides], current[(side + 1) % sides],
                                      current[side]))
                    previous = current
                tip = bm.verts.new(end_point + outward * reach)
                for side in range(sides):
                    bm.faces.new((previous[side], previous[(side + 1) % sides], tip))
            elif cap != "open":
                raise ValueError('Caps are "round", "point", "flat" or "open".')
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _hair_part(name, bm):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def catkit_hair(name, center, radius, length, wave=0.6, flare=0.35, clumps=16, bangs=7,
                bang_length=0.85, front_locks=1, part=0.0, seed=0, material=None):
    """Layered stylized hair for a head: a scalp cap, a back volume and wavy chunks.

    `center` is the head's centre and `radius` its half-width, in metres; the
    face looks toward -Y. `length` is how far the longest hair falls below the
    crown; under about 1.6 radii there is no back volume or long chunks, only
    the cap, side locks and bangs. `wave` (0-1) is how strongly the chunks
    curve in S-waves and `flare` how much wider the hair gets toward its ends,
    relative to the head. `clumps` sets the number of outer chunks; an inner
    layer of about half as many fills beneath them. `bangs` pointed locks fall
    over the forehead and end `bang_length` of the way from the hairline down
    to the eye line just above the head's centre; 0 bangs leave the forehead
    clear. `front_locks` locks per side fall in front of the shoulders. `part`
    moves the parting toward +X (positive) or -X. `seed` varies lengths and
    waves. Returns the parts, which share `material` when given.
    """
    if radius <= 0 or length <= 0:
        raise ValueError("radius and length are positive sizes in metres.")
    if clumps < 4 or bangs < 0 or front_locks < 0:
        raise ValueError("Use at least 4 clumps and no negative bangs or front locks.")
    center = Vector(center)
    r = float(radius)
    rng = random.Random(seed)
    parts = []

    # Scalp cap: no skin shows between the locks. Fuller on top, like a crown of hair.
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=r * 1.08)
    for vert in bm.verts:
        vert.co.y = vert.co.y * 0.98 + r * 0.04
        vert.co.z = vert.co.z * 1.06 + r * 0.06
    face = [vert for vert in bm.verts if vert.co.y < -r * 0.2 and vert.co.z < r * 0.5]
    bmesh.ops.delete(bm, geom=face, context="VERTS")
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    parts.append(_hair_part(f"{name} cap", bm))

    crown = center + Vector((part * r * 0.3, r * 0.05, r * 1.12))
    bottom = crown.z - length
    long_hair = length > r * 1.6

    # Back volume: fills the space under the chunks so nothing shows through.
    if long_hair:
        bm = bmesh.new()
        rings, segments = 16, 40
        grid = []
        for ring in range(rings + 1):
            t = ring / rings
            row = []
            for step in range(segments + 1):
                a = math.radians(-112 + 224 * step / segments)  # 0 degrees is straight back
                position = center + Vector((math.sin(a) * r * (0.97 + flare * t ** 1.2),
                                            math.cos(a) * r * (0.92 + 0.25 * flare * t), 0))
                position.z = center.z + r * 0.3 - (center.z + r * 0.3 - bottom - r * 0.25) * t
                row.append(bm.verts.new(position))
            grid.append(row)
        for ring in range(rings):
            for step in range(segments):
                bm.faces.new((grid[ring][step], grid[ring][step + 1], grid[ring + 1][step + 1],
                              grid[ring + 1][step]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        parts.append(_hair_part(f"{name} volume", bm))

    def clump(label, points, width, thickness, up):
        obj = catkit_sweep(label, points, width, thickness, up=up, sides=14, samples=48,
                           caps=("round", "point"))
        parts.append(obj)
        return obj

    def profile(w, steps, thickness):
        """Widths and thicknesses along a chunk: full early, tapering to a point."""
        widths, depths = [], []
        for step in range(steps):
            t = step / (steps - 1)
            shape = math.sin(math.pi * min(1.0, 0.25 + t * 0.85)) if t < 0.9 else (1 - t) * 4
            shape = 0.0 if step == steps - 1 else max(shape, 0.0)
            widths.append(w * shape * (0.75 if step == 0 else 1.0))
            depths.append(w * thickness * shape)
        return widths, depths

    def on_head(px, pz, shell):
        """A point on a shell `shell` radii around the head, at height pz, toward the front."""
        height = max(-0.98, min(0.98, (pz - center.z) / (r * shell)))
        ring = r * shell * math.sqrt(1 - height * height)
        px = max(-ring * 0.97, min(ring * 0.97, px))
        return center + Vector((px, -math.sqrt(max(ring * ring - px * px, 0)), pz - center.z))

    # Two layers of thick wavy chunks around the sides and back. The inner layer
    # fills; the outer layer, offset by half a chunk, gives the silhouette its
    # staggered points and the surface its grooves.
    if long_hair:
        span = math.radians(236)
        layers = ((clumps // 2 + 2, 0.0, 0.92), (clumps, 0.08, 1.0))
        for layer, (count, inset, reach_scale) in enumerate(layers):
            for index in range(count):
                a = -span / 2 + span * (index + 0.5 + 0.5 * layer + rng.uniform(-0.15, 0.15)) / count
                out = Vector((math.sin(a), math.cos(a), 0))
                across = Vector((math.cos(a), -math.sin(a), 0))
                reach = length * reach_scale * rng.uniform(0.82, 1.0)
                phase = rng.uniform(0, math.tau)
                # Over the scalp from near the crown to ear level, then falling.
                path = []
                for elevation in (75, 55, 32, 10):
                    e = math.radians(elevation)
                    shell = r * (1.1 + inset)
                    point = center + out * (shell * math.cos(e))
                    point.z += shell * math.sin(e) + r * 0.06
                    path.append(point)
                start_z = path[-1].z
                fall = max(reach - (crown.z - start_z), r)
                steps = 11
                for step in range(1, steps):
                    t = step / (steps - 1)
                    grow = min(1.0, t * 2.0)  # waves start below the ears
                    swell = wave * r * 0.22 * math.sin(t * math.tau * 1.4 + phase) * grow
                    sway = wave * r * 0.42 * math.sin(t * math.tau * 1.15 + phase * 0.7) * grow
                    sx = r * (1.08 + inset + flare * t ** 1.2) + swell
                    sy = r * (1.0 + inset + 0.28 * flare * t) + swell * 0.6
                    point = center + Vector((out.x * sx, out.y * sy, 0)) + across * sway
                    point.z = start_z - fall * t
                    path.append(point)
                steps = len(path)
                # The tip curls outward and to one side.
                turn = math.copysign(1, math.sin(phase))
                curl = out * (r * 0.18 * wave) + across * (r * 0.14 * wave * turn)
                path[-1] += curl
                path[-2] += curl * 0.4
                # Each chunk is about twice its share of the circumference, so they overlap.
                share = r * (1.0 + flare * 0.6) * span / count
                w = share * (2.0 + 0.4 * layer) * rng.uniform(0.9, 1.12)
                widths, depths = profile(w, steps, 0.42)
                clump(f"{name} clump {layer}-{index}", path, widths, depths, out)

    # Locks in front of the shoulders, framing the face.
    for side in (-1, 1):
        for lock in range(front_locks):
            reach = (length * 0.72 if long_hair else min(length, r * 1.3)) * (1 - 0.15 * lock)
            phase = rng.uniform(0, math.tau)
            path = []
            steps = 10
            for step in range(steps):
                t = step / (steps - 1)
                grow = min(1.0, t * 2)
                sway = wave * r * 0.16 * math.sin(t * math.tau * 1.4 + phase) * grow
                swell = wave * r * 0.1 * math.sin(t * math.tau + phase) * grow
                point = center + Vector((side * (r * (0.92 + 0.12 * lock + 0.3 * t) + sway),
                                         -r * (0.35 + 0.08 * lock) - r * 0.2 * t + swell,
                                         r * 0.6 - reach * t))
                path.append(point)
            path[-1] += Vector((side * r * 0.1 * wave, -r * 0.06, 0))
            out = Vector((side, -0.4, 0)).normalized()
            widths, depths = profile(r * 0.5, steps, 0.42)
            label = f"{name} side lock {'left' if side > 0 else 'right'} {lock}"
            clump(label, path, widths, depths, out)

    # Bangs: big pointed locks from the parting, lying on the scalp, then hanging
    # close over the forehead and thinning to flat points of varied length, with
    # forehead showing between the tips.
    eye_line = center.z + r * 0.05
    hairline = center.z + r * 0.6
    for index in range(bangs):
        f = (index + 0.5) / bangs * 2 - 1  # -1 at the face's right (-X), 1 at its left
        x = f * r * 0.8 + part * r * 0.15
        side = math.copysign(1, f) if abs(f) > 0.05 else 0
        drop = bang_length * (0.75 + 0.4 * rng.random()) * (1 - 0.3 * abs(f) ** 1.5)
        tip_z = hairline - (hairline - eye_line) * min(drop, 1.1)

        root = crown + Vector((x * 0.2, -r * 0.05, 0))
        top = on_head(x * 0.7, center.z + r * 0.92, 1.12)
        brow = on_head(x * 0.95, hairline, 1.09)
        hang = on_head(x * 1.0 + side * r * 0.03, (hairline + tip_z) / 2, 1.06)
        tip = on_head(x * 0.98 + side * r * 0.07, tip_z, 1.03)
        w = r * rng.uniform(0.44, 0.56)
        clump(f"{name} bang {index}", [root, top, brow, hang, tip],
              [w * 0.75, w, w * 0.92, w * 0.55, 0], [w * 0.34, w * 0.36, w * 0.26, w * 0.14, 0],
              (0, -1, 0.4))

    if material is not None:
        for obj in parts:
            obj.data.materials.append(material)
    return parts


def catkit_tile(name, size, heights, kinds, materials, *, triangulate=False):
    """Square ground tile. Rows run from -Y to +Y, with corner heights in metres and one material key per quad.

    `triangulate` gives each triangle its own flat normal, so a game's packed format can leave normals out.
    """
    n = len(heights) - 1
    if not math.isfinite(size) or size <= 0 or n < 1 or any(len(row) != n + 1 for row in heights):
        raise ValueError("Give a positive size and a square grid of at least 2 by 2 corner heights.")
    if len(kinds) != n or any(len(row) != n for row in kinds):
        raise ValueError(f"Give {n} rows of {n} material keys for the quads.")
    keys = list(dict.fromkeys(key for row in kinds for key in row))
    slots = {key: index for index, key in enumerate(keys)}
    surfaces = [materials[key] for key in keys]
    vertices = [(size * (x / n - .5), size * (y / n - .5), round(height * 16) / 16)
                for y, row in enumerate(heights) for x, height in enumerate(row)]
    faces = []
    for y in range(n):
        for x in range(n):
            i = y * (n + 1) + x
            faces.append((i, i + 1, i + n + 2, i + n + 1))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    if triangulate:
        # Keep Blender's choice of diagonal, but give each triangle its own flat normal.
        mesh.calc_loop_triangles()
        triangles = [(tuple(tri.vertices), tri.polygon_index) for tri in mesh.loop_triangles]
        mesh.clear_geometry()
        mesh.from_pydata(vertices, [], [face for face, _ in triangles])
    for surface in surfaces:
        mesh.materials.append(surface)
    for face in mesh.polygons:
        quad = triangles[face.index][1] if triangulate else face.index
        face.material_index = slots[kinds[quad // n][quad % n]]
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj
