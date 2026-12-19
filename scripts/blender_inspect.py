"""Check and render the imported GLB in a disposable scene."""

import json
import math
import os
import time
from array import array
from contextlib import contextmanager

import bpy
from mathutils import Vector


@contextmanager
def preview_compute_device():
    """Borrow GPU preferences for this job without changing the user's defaults."""
    preferences = bpy.context.preferences.addons["cycles"].preferences
    previous_backend = preferences.compute_device_type
    previous_devices = {(device.id, device.type): device.use for device in preferences.devices}
    backend = "CPU"
    try:
        supported = {item[0] for item in preferences.get_device_types(bpy.context)}
        for candidate in ("OPTIX", "METAL", "HIP", "ONEAPI", "CUDA"):
            if candidate not in supported:
                continue
            try:
                devices = preferences.get_devices_for_type(candidate)
                if not any(device.type == candidate for device in devices):
                    continue
                preferences.compute_device_type = candidate
                for device in preferences.devices:
                    device.use = device.type == candidate
                backend = candidate
                break
            except (RuntimeError, TypeError, ValueError):
                continue
        yield backend
    finally:
        preferences.compute_device_type = previous_backend
        for device in preferences.devices:
            # Newly enumerated entries retain Blender's usual defaults.
            device.use = previous_devices.get((device.id, device.type), device.type != "CPU")


@contextmanager
def persistent_render(scene):
    """Keep Cycles' session, BVH and kernels between the views of one job.

    Without it every view rebuilds them, most of a review sheet's time. Turning it
    off again frees the session, so nothing reaches the next job.
    """
    scene.render.use_persistent_data = True
    try:
        yield
    finally:
        scene.render.use_persistent_data = False


def configure_cpu_preview(scene):
    cycles = scene.cycles
    cycles.device = "CPU"
    if cycles.use_denoising:
        try:
            cycles.denoiser = "OPENIMAGEDENOISE"
        except TypeError:
            # Some distro builds have no denoiser enum entries. Keep the full sample count.
            cycles.use_denoising = False
            print("[CatKit preview] Open Image Denoise unavailable; rendering without denoising")

    if os.environ.get("CATKIT_CPU_PREVIEW") != "fast":
        return
    # Dedicated workers can use all available threads. The smooth sky gradient
    # needs only a small importance map, even at full output resolution.
    scene.render.threads_mode = "AUTO"
    scene.world.cycles.sampling_method = "MANUAL"
    scene.world.cycles.sample_map_resolution = 64
    # Keep the extra samples for portraits and the unfiltered wireframe.
    if cycles.use_denoising and cycles.samples == 16:
        cycles.samples = 8
        cycles.denoising_prefilter = "FAST"


def render_preview(scene, backend):
    # Leave room for the editor on a shared desktop.
    scene.render.threads_mode = "FIXED"
    scene.render.threads = min(4, os.cpu_count() or 1)
    if backend == "CPU":
        configure_cpu_preview(scene)
    else:
        scene.cycles.device = "GPU"
        scene.cycles.denoiser = "OPTIX" if backend == "OPTIX" else "OPENIMAGEDENOISE"
    try:
        bpy.ops.render.render(write_still=True, scene=scene.name)
    except RuntimeError as error:
        if backend == "CPU":
            raise
        print(f"[CatKit preview] GPU render failed; retrying on CPU: {error}")
        backend = "CPU"
        configure_cpu_preview(scene)
        bpy.ops.render.render(write_still=True, scene=scene.name)
    print(f"[CatKit preview] renderer={backend}")
    return backend


def compose_review(output_dir):
    """Join five rendered PNGs and a 128px perspective thumbnail in a 3x2 grid, without PIL."""
    tile = 512
    thumbnail = 128
    width, height = tile * 3, tile * 2
    # Blender image pixels are bottom-up, as are these row offsets.
    sheet = array("f", (0.08, 0.08, 0.08, 1.0)) * (width * height)
    perspective = None
    for view, column, row in (
        ("perspective", 0, 1), ("front", 1, 1), ("side", 2, 1),
        ("back", 0, 0), ("low", 1, 0),
    ):
        filename = os.path.join(output_dir, f"review-{view}.png")
        image = bpy.data.images.load(filename, check_existing=False)
        try:
            pixels = array("f", [0.0]) * (tile * tile * 4)
            image.pixels.foreach_get(pixels)
            if view == "perspective":
                perspective = pixels
            x = column * tile
            y = row * tile
            for source_row in range(tile):
                start = source_row * tile * 4
                target = ((y + source_row) * width + x) * 4
                sheet[target:target + tile * 4] = pixels[start:start + tile * 4]
        finally:
            bpy.data.images.remove(image)
            os.remove(filename)

    # Nearest-neighbor downsampling makes small-scale silhouette loss visible.
    left, bottom = tile * 2 + (tile - thumbnail) // 2, (tile - thumbnail) // 2
    for y in range(thumbnail):
        for x in range(thumbnail):
            source = ((y * 4) * tile + x * 4) * 4
            target = ((bottom + y) * width + left + x) * 4
            sheet[target:target + 4] = perspective[source:source + 4]

    image = bpy.data.images.new("CatKit review contact sheet", width, height, alpha=True)
    try:
        image.pixels.foreach_set(sheet)
        image.file_format = "PNG"
        image.filepath_raw = os.path.join(output_dir, "preview.png")
        image.save()
    finally:
        bpy.data.images.remove(image)


def portrait_frame(scene, depsgraph, low, high):
    """Frame the evaluated head, including a margin for hair, hat and collar."""
    import re
    head = re.compile(r"(?:^|[ ._:/-]|mixamorig)head(?:\.\d+)?$", re.I)
    minimum, maximum = high.copy(), low.copy()
    materials = []
    for original in scene.objects:
        if original.type != "MESH":
            continue
        obj = original.evaluated_get(depsgraph)
        groups = {group.index for group in obj.vertex_groups if head.search(group.name)}
        if groups:
            points = (v.co for v in obj.data.vertices
                      if any(g.group in groups and g.weight >= 0.45 for g in v.groups))
        elif head.search(obj.name) or head.search(obj.data.name) or head.search(obj.parent_bone):
            points = map(Vector, obj.bound_box)
        else:
            continue
        # A rig may define every bone group even on meshes with no head weights.
        for index, point in enumerate(points):
            if index == 0:
                materials.extend(obj.data.materials)
            world = obj.matrix_world @ point
            for axis in range(3):
                minimum[axis] = min(minimum[axis], world[axis])
                maximum[axis] = max(maximum[axis], world[axis])
    if max(maximum - minimum) <= 0:
        # Untagged geometry on a static character. Keep a standalone head whole.
        minimum, maximum = low.copy(), high.copy()
        size = high - low
        if size.z > 1.5 * size.y and size.x < 1.25 * size.z:
            minimum.z = high.z - 0.38 * size.z
            for axis in (0, 1):
                middle = (low[axis] + high[axis]) / 2
                minimum[axis], maximum[axis] = middle - 0.2 * size.z, middle + 0.2 * size.z
        materials = [mat for obj in scene.objects if obj.type == "MESH" for mat in obj.data.materials]
    size = maximum - minimum
    center = (minimum + maximum) * 0.5
    center.z -= size.z * 0.06
    scale = max(size.z * 1.52, size.x * 1.4, size.y * 1.35)
    distance = (high - low).length * 1.5
    spots = [{"kind": "portrait", "parts": [label], "location": list(center),
              "camera": list(center + Vector((side, -1, 0)).normalized() * distance)}
             for side, label in [(0, "front"), (-1, "left three-quarter"), (1, "right three-quarter")]]
    # Show an unambiguous small base-colour page beside the lit views. Never guess
    # between several maps or substitute a normal/roughness texture.
    maps = {link.from_node.image for mat in set(materials) if mat and mat.node_tree
            for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED"
            for link in node.inputs["Base Color"].links if link.from_node.type == "TEX_IMAGE"
            and link.from_node.image}
    atlas = next(iter(maps)) if len(maps) == 1 else None
    if atlas and 0 < min(atlas.size) and max(atlas.size) <= 512:
        spots.append({"kind": "atlas", "parts": [atlas.name]})
    return spots, scale


def atlas_pixels(image, tile):
    """Magnify without interpolation or modifying the imported colour map."""
    import numpy as np
    width, height = image.size
    source = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(source)
    pixels = np.full((tile, tile, 4), 0.08, dtype=np.float32)
    pixels[:, :, 3] = 1
    scale = tile / max(width, height)
    w, h = max(1, round(width * scale)), max(1, round(height * scale))
    x, y = (tile - w) // 2, (tile - h) // 2
    pixels[y:y+h, x:x+w] = source.reshape(height, width, 4)[
        (np.arange(h) * height // h)[:, None], np.arange(w) * width // w]
    return array("f", pixels.tobytes())


def compose_contacts(output_dir, spots, tile=512, columns=3, prefix="contact", name="preview.png"):
    """Tile close-ups left to right, top to bottom, and describe each panel."""
    rows = (len(spots) + columns - 1) // columns
    width, height = tile * min(columns, len(spots)), tile * rows
    sheet = array("f", (0.08, 0.08, 0.08, 1.0)) * (width * height)
    panels = []
    for index, spot in enumerate(spots):
        column, row = index % columns, index // columns
        if spot.get("kind") == "atlas":
            pixels = atlas_pixels(bpy.data.images[spot["parts"][0]], tile)
        else:
            filename = os.path.join(output_dir, f"{prefix}-{index}.png")
            image = bpy.data.images.load(filename, check_existing=False)
            try:
                pixels = array("f", [0.0]) * (tile * tile * 4)
                image.pixels.foreach_get(pixels)
            finally:
                bpy.data.images.remove(image)
                os.remove(filename)
        # Blender image rows run bottom-up; panel rows are listed top-down.
        y = height - (row + 1) * tile
        for source_row in range(tile):
            start = source_row * tile * 4
            target = ((y + source_row) * width + column * tile) * 4
            sheet[target:target + tile * 4] = pixels[start:start + tile * 4]
        panels.append({"x": column * tile, "y": row * tile, "width": tile, "height": tile, **spot})
    image = bpy.data.images.new("CatKit contact sheet", width, height, alpha=True)
    try:
        image.pixels.foreach_set(sheet)
        image.file_format = "PNG"
        image.filepath_raw = os.path.join(output_dir, name)
        image.save()
    finally:
        bpy.data.images.remove(image)
    return {"coordinateOrigin": "top-left", "imageSize": {"width": width, "height": height},
            "panels": panels}


def _inside_out(part):
    """Check each edge-connected shell independently, even when two share a vertex."""
    polys, edges, verts = part["polys"], part["edge_faces"], part["verts"]
    flip = {}
    for seed in range(len(polys)):
        if seed in flip:
            continue
        flip[seed], queue, shell = False, [seed], []
        closed = True
        while queue:
            face = queue.pop()
            shell.append(face)
            polygon = polys[face]
            for k, a in enumerate(polygon):
                b = polygon[(k + 1) % len(polygon)]
                shared = edges[min(a, b), max(a, b)]
                if len(shared) != 2:
                    closed = False
                    continue
                other = shared[0] if shared[1] == face else shared[1]
                if other in flip:
                    continue
                ring = polys[other]
                same = ring[(ring.index(a) + 1) % len(ring)] == b
                flip[other] = flip[face] != same
                queue.append(other)

        if closed:
            # Keep the origin nearby so a tiny detail far from zero keeps its sign.
            origin = verts[polys[seed][0]]
            volume = 0.0
            for face in shell:
                polygon = polys[face]
                start = verts[polygon[0]] - origin
                for k in range(1, len(polygon) - 1):
                    cross = (verts[polygon[k]] - origin).cross(verts[polygon[k + 1]] - origin)
                    volume += (-1 if flip[face] else 1) * start.dot(cross)
            if volume == 0:
                continue
            wrong = volume > 0
        else:
            # An open sheet has no inside. Only inconsistent winding is knowable.
            wrong = sum(flip[face] for face in shell) <= len(shell) / 2
        flipped = [face for face in shell if flip[face] == wrong]
        if flipped:
            yield closed, len(shell), flipped


def _place(point):
    return [round(c, 4) for c in point]


def _face_centre(part, face):
    polygon = part["polys"][face]
    return sum((part["verts"][i] for i in polygon), Vector()) / len(polygon)


def _crossing_point(a, b):
    """Where an edge of one part passes through a face of the other."""
    for first, second, faces in ((a, b, {i for i, _ in a["bvh"].overlap(b["bvh"])}),
                                 (b, a, {i for i, _ in b["bvh"].overlap(a["bvh"])})):
        for face in faces:
            polygon = first["polys"][face]
            for k in range(len(polygon)):
                start, end = first["verts"][polygon[k - 1]], first["verts"][polygon[k]]
                hit = second["bvh"].ray_cast(start, end - start, (end - start).length)[0]
                if hit is not None:
                    return hit
    return None


# Past this many distinct vertex coordinates on an axis, a model is not on a voxel
# grid: grids stop at 256 voxels per axis.
_GRID_COORDINATES = 600


def catkit_check_facts(scene):
    """Measure what CatKit's automatic checks judge: which parts touch, rest on
    the ground or float, faces that z-fight, visible gaps, faces that are inside
    out or have no area, each object's surface for triangle density, edges
    joining three or more faces, and how well the model sits on a voxel grid.
    Judging severity is left to the caller. "at" is where a fact was measured, in
    the scene's metres, and "size" the extent of the smaller piece it concerns.

    Contact detection is shared with the review close-ups: the job's helper
    modules share one namespace, reached through the injected hotspot function.
    """
    helpers = catkit_contact_hotspots.__globals__
    depsgraph = bpy.context.evaluated_depsgraph_get()
    objects, materials, double_sided = [], set(), set()
    # Voxel evidence: triangles facing along an axis, and while (nearly) all do,
    # the distinct vertex coordinates per axis. Off-grid models stop collecting
    # at their first sloped object, so they cost nothing.
    faces = aligned = 0
    lattice = [set(), set(), set()]
    sloped = None
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            points = [evaluated.matrix_world @ vertex.co for vertex in mesh.vertices]
            if not points:
                continue
            for material in mesh.materials:
                if material is None:
                    continue
                materials.add(material.name)
                # glTF import culls back faces only on single-sided materials.
                if not material.use_backface_culling:
                    double_sided.add(material.name)
            area, flat = 0.0, []
            for triangle in mesh.loop_triangles:
                a, b, c = (points[index] for index in triangle.vertices)
                normal = (b - a).cross(c - a)
                twice = normal.length
                area += twice / 2
                if twice > 2e-12:
                    faces += 1
                    # Within 0.1 degrees of an axis: cos(0.1 deg) = 0.9999985.
                    if max(abs(normal.x), abs(normal.y), abs(normal.z)) >= twice * .9999985:
                        aligned += 1
                    elif sloped is None:
                        sloped = {"part": obj.name, "at": _place((a + b + c) / 3)}
                if triangle.area <= 1e-12:
                    flat.append((a + b + c) / 3)
            if aligned < .99 * faces:
                lattice = None
            if lattice:
                for k in range(3):
                    if lattice[k] is not None:
                        lattice[k].update(round(p[k], 5) for p in points)
                        if len(lattice[k]) > _GRID_COORDINATES:
                            lattice[k] = None
            objects.append({
                "name": obj.name,
                "triangles": len(mesh.loop_triangles),
                "degenerate": len(flat),
                **({"degenerateAt": _place(flat[0])} if flat else {}),
                "area": round(area, 6),
                "min": [round(min(p[k] for p in points), 5) for k in range(3)],
                "max": [round(max(p[k] for p in points), 5) for k in range(3)],
            })
        finally:
            evaluated.to_mesh_clear()
    grid = {"faces": faces, "aligned": aligned, **({"sloped": sloped} if sloped else {})}
    if lattice and objects:
        low = [min(item["min"][k] for item in objects) for k in range(3)]
        grid["offsets"] = [None if values is None else sorted({round(c - low[k], 5) for c in values})
                           for k, values in enumerate(lattice)]
    parts = helpers["_construction_parts"](scene)
    if not parts:
        return {"objects": objects, "materials": sorted(materials), "parts": 0, "grid": grid}
    low = Vector([min(p["min"][k] for p in parts) for k in range(3)])
    high = Vector([max(p["max"][k] for p in parts) for k in range(3)])
    radius = max((high - low).length / 2, 1e-3)
    # About one pixel of the review sheet: closer parts read as touching.
    touch, reach = radius * .01, radius * .1

    def nearest(a, b):
        best, place = reach, None
        for point in a["verts"]:
            location, _, _, distance = b["bvh"].find_nearest(point, best)
            if location is not None:
                best, place = distance, (point + location) / 2
                if best <= touch:
                    break
        return best, place

    def across(a, b):
        """Where an edge of a lies on b with both its ends beyond it, as a post does behind a board."""
        low, high = ([b[side][k] + grow for k in range(3)] for side, grow in (("min", -touch), ("max", touch)))
        if any(a["max"][k] < low[k] or a["min"][k] > high[k] for k in range(3)):
            return None
        for u, v in a["edge_faces"]:
            start, along = a["verts"][u], a["verts"][v] - a["verts"][u]
            if along.length <= touch:
                continue
            # Only the stretch beside b can be on it.
            first, last = 0.0, 1.0
            for k in range(3):
                if abs(along[k]) < 1e-12:
                    if not low[k] <= start[k] <= high[k]:
                        first, last = 1.0, 0.0
                    continue
                ends = sorted(((low[k] - start[k]) / along[k], (high[k] - start[k]) / along[k]))
                first, last = max(first, ends[0]), min(last, ends[1])
            if first > last:
                continue
            steps = min(16, math.ceil((last - first) * along.length / touch)) or 1
            for step in range(steps + 1):
                point = start + along * (first + (last - first) * step / steps)
                location, _, _, distance = b["bvh"].find_nearest(point, touch)
                if location is not None:
                    return distance, (point + location) / 2
        return None

    def inside(a, b):
        return (all(b["min"][k] <= a["min"][k] and a["max"][k] <= b["max"][k] for k in range(3))
                and helpers["_inside"](b, a["verts"][0]))

    links = [set() for _ in parts]
    gaps_between, pairs = {}, {}
    for i, a in enumerate(parts):
        for j in range(i + 1, len(parts)):
            b = parts[j]
            if any(a["max"][k] < b["min"][k] - reach or a["min"][k] > b["max"][k] + reach for k in range(3)):
                continue
            crossing = bool(a["bvh"].overlap(b["bvh"]))
            # A part buried whole in another, like a pupil set into an eye, is attached.
            distance, place = (0.0, None) if crossing or inside(a, b) or inside(b, a) else \
                min(nearest(a, b), nearest(b, a), key=lambda found: found[0])
            if distance > touch:
                distance, place = across(a, b) or across(b, a) or (distance, place)
            if distance >= reach:
                continue
            gaps_between[i, j] = distance, place
            if distance <= touch:
                links[i].add(j)
                links[j].add(i)
            if a["name"] != b["name"]:
                key = tuple(sorted((a["name"], b["name"])))
                known = pairs.setdefault(key, {"parts": list(key), "distance": reach, "crossing": False})
                if crossing and not known["crossing"]:
                    place, known["crossing"] = _crossing_point(a, b), True
                elif distance >= known["distance"]:
                    continue
                known["distance"] = min(known["distance"], distance)
                known["size"] = round(min(a["dims"][2], b["dims"][2]), 4)
                if place is not None:
                    known["at"] = _place(place)

    # Parts on the ground hold up whatever touches them, directly or through other parts.
    held = {i for i, part in enumerate(parts) if part["min"][2] <= low.z + touch}
    queue = list(held)
    while queue:
        for j in links[queue.pop()] - held:
            held.add(j)
            queue.append(j)
    floating, seen = [], set()
    for start in range(len(parts)):
        if start in held or start in seen:
            continue
        cluster, queue = {start}, [start]
        while queue:
            for j in links[queue.pop()] - cluster:
                cluster.add(j)
                queue.append(j)
        seen |= cluster
        gap, place, other = min(((*found, j if i in cluster else i)
                                 for (i, j), found in gaps_between.items()
                                 if (i in cluster) != (j in cluster)),
                                key=lambda found: found[0], default=(None, None, None))
        names = sorted({parts[i]["name"] for i in cluster})
        if place is None:
            lowest = min(cluster, key=lambda i: parts[i]["min"][2])
            place = (parts[lowest]["min"] + parts[lowest]["max"]) / 2
        # Loose pieces of an object whose other pieces are held: its name alone would blame all of it.
        loose = {}
        if any(part["name"] in names for i, part in enumerate(parts) if i not in cluster):
            middle = (Vector([min(parts[i]["min"][k] for i in cluster) for k in range(3)])
                      + Vector([max(parts[i]["max"][k] for i in cluster) for k in range(3)])) / 2
            own, others = ({material for i, part in enumerate(parts) if part["name"] in names
                            and (i in cluster) == inside for material in part["material"]} for inside in (True, False))
            loose = {"loose": {"pieces": len(cluster), "centre": _place(middle),
                               **({"material": own.pop()} if len(own) == 1 and not own & others else {})}}
        floating.append({
            "parts": names[:6], "partCount": len(names), **loose,
            "gap": None if gap is None else round(gap, 4),
            **({} if other is None else {"nearest": parts[other]["name"]}),
            "at": _place(place),
            "above": round(min(parts[i]["min"][2] for i in cluster) - low.z, 4),
            "size": round(max((parts[i]["max"] - parts[i]["min"]).length for i in cluster), 4),
        })

    everything = helpers["_Scene"](parts)
    overlaps = {}
    for (i, j), samples in helpers["_overlaps"](parts, everything, radius, matching_paint=True).items():
        key = tuple(sorted((parts[i]["name"], parts[j]["name"])))
        middle = sum((point for point, *_ in samples), Vector()) / len(samples)
        point, _, pair = min(samples, key=lambda sample: (sample[0] - middle).length)
        overlaps.setdefault((key, pair["sameColor"]), []).append(
            {"samples": len(samples), "at": _place(point),
             "size": round(min(parts[i]["dims"][2], parts[j]["dims"][2]), 4),
             "faces": sorted([parts[part]["name"], face] for part, face in zip((i, j), pair["faces"])),
             "angle": round(pair["angle"], 2), "distance": round(pair["distance"], 6)})
    big = lambda part: part["dims"][1] >= .15 * radius
    gaps = {}
    for (i, j), samples in helpers["_gaps"](parts, everything, radius, big).items():
        widths = [sample[1] for sample in samples]
        # Evenly spaced matching boards, like crate slats, leave their gaps on purpose.
        if (all(abs(x - y) <= .15 * max(x, y) for x, y in zip(parts[i]["dims"], parts[j]["dims"]))
                and max(widths) - min(widths) <= .2 * max(widths)):
            continue
        key = tuple(sorted((parts[i]["name"], parts[j]["name"])))
        _, width, point, direction, _ = max(samples, key=lambda sample: sample[1])
        if width > gaps.get(key, {"width": 0})["width"]:
            gaps[key] = {"width": width, "at": _place(point + direction * width / 2)}

    # Welded edges shared by three or more faces: usually inner or doubled faces.
    # Four faces all facing different ways are two solids touching along an edge
    # only, as diagonal voxels do.
    non_manifold = {}
    for part in parts:
        normals = part["normals"]
        for (u, v), shared in part["edge_faces"].items():
            if len(shared) > 2:
                known = non_manifold.setdefault(part["name"], {
                    "name": part["name"], "edges": 0,
                    "at": _place((part["verts"][u] + part["verts"][v]) / 2)})
                known["edges"] += 1
                if len(shared) == 4 and all(normals[f].dot(normals[g]) < .9
                                            for n, f in enumerate(shared) for g in shared[n + 1:]):
                    known["diagonal"] = known.get("diagonal", 0) + 1

    inverted = {}
    for part in parts:
        for closed, count, flipped in _inside_out(part):
            culled = [face for face in flipped if part["material"][face] not in double_sided]
            # An open surface can only warrant a note. Two-sided sheets show both ways.
            if not closed and not culled:
                continue
            key = part["name"], closed, not culled, len(flipped) == count
            known = inverted.setdefault(key, {
                "name": part["name"], "faces": 0, "inverted": 0,
                "at": _place(_face_centre(part, (culled or flipped)[0])),
                "size": round(part["dims"][2], 4), "doubleSided": not culled,
                **({} if closed else {"open": True})})
            known["faces"] += count
            known["inverted"] += len(flipped)
    return {
        "objects": objects, "materials": sorted(materials), "parts": len(parts),
        "empties": sorted(obj.name for obj in scene.objects if obj.type == "EMPTY"),
        "bounds": {"min": [round(c, 5) for c in low], "max": [round(c, 5) for c in high]},
        "touch": round(touch, 6),
        "pairs": [{**pair, "distance": round(pair["distance"], 5)} for pair in pairs.values()],
        "floating": floating,
        "overlaps": [{"parts": list(key), "samples": sum(place["samples"] for place in places),
                      "places": sorted(places, key=lambda place: -place["samples"])[:6],
                      "placeCount": len(places), **({"sameColor": True} if same else {})}
                     for (key, same), places in overlaps.items()],
        "gaps": [{"parts": list(key), **gap, "width": round(gap["width"], 4)} for key, gap in gaps.items()],
        "inverted": list(inverted.values()),
        "nonManifold": list(non_manifold.values()),
        "grid": grid,
    }


def _cull_back_faces(scene):
    """Cycles ignores the viewport culling flag. Let rays through the back instead."""
    materials = set()
    default = None
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        # A glTF primitive without a material is single-sided too.
        if not obj.material_slots:
            obj.data.materials.append(None)
        for slot in obj.material_slots:
            if not slot.material:
                if default is None:
                    default = bpy.data.materials.new("CatKit default")
                    default.use_backface_culling = True
                slot.material = default
            if slot.material.use_backface_culling:
                materials.add(slot.material)
    for material in materials:
        material.use_nodes = True
        tree = material.node_tree
        surface = tree.get_output_node("CYCLES").inputs["Surface"]
        if not surface.is_linked:
            continue
        mix = tree.nodes.new("ShaderNodeMixShader")
        # Shadow and bounce rays travel from the receiver towards the light.
        # Reverse the test for them or a missing panel leaves a solid black shadow.
        transparent = tree.nodes.new("ShaderNodeMath")
        transparent.operation = "COMPARE"
        transparent.inputs[2].default_value = .5
        tree.links.new(tree.nodes.new("ShaderNodeNewGeometry").outputs["Backfacing"], transparent.inputs[0])
        tree.links.new(tree.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"], transparent.inputs[1])
        tree.links.new(transparent.outputs[0], mix.inputs[0])
        tree.links.new(surface.links[0].from_socket, mix.inputs[1])
        tree.links.new(tree.nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[2])
        tree.links.new(mix.outputs[0], surface)


def render_inspection(scene, view, output_dir):
    bpy.context.view_layer.update()
    if view == "checks" or globals().get("catkit_checks"):
        started = time.perf_counter()
        try:
            facts = catkit_check_facts(scene)
        except Exception as error:  # A failed measurement must not cost the preview.
            facts = {"error": f"{type(error).__name__}: {error}"[:300]}
        facts["ms"] = round((time.perf_counter() - started) * 1000)
        with open(os.path.join(output_dir, "checks.json"), "w", encoding="utf-8") as stream:
            json.dump(facts, stream)
        if view == "checks":
            return
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points = [
        obj.matrix_world @ Vector(corner)
        for original in scene.objects
        if original.type == "MESH"
        for obj in [original.evaluated_get(depsgraph)]
        for corner in obj.bound_box
    ]
    if not points:
        raise ValueError("The selected GLB has no mesh to inspect.")
    low = Vector(tuple(min(point[axis] for point in points) for axis in range(3)))
    high = Vector(tuple(max(point[axis] for point in points) for axis in range(3)))
    center = (low + high) * 0.5
    radius = max((point - center).length for point in points)
    if not math.isfinite(radius) or radius <= 0:
        raise ValueError("The selected GLB has invalid or zero-size bounds.")
    spots = catkit_contact_hotspots(scene, findings=globals().get("catkit_findings") or []) \
        if view == "contacts" else \
        catkit_expression_spots() if view == "expressions" else []
    if view == "contacts" and 0 < len(spots) < 3:
        # One or two close-ups don't show what they are of.
        spots.append({"kind": "overview", "parts": ["the whole model"], "location": list(center),
                      "camera": list(center + Vector((1.2, -1.6, 1)))})
    if view == "portrait":
        spots, portrait_scale = portrait_frame(scene, depsgraph, low, high)
    close_ups = view in ("contacts", "expressions", "portrait")
    if close_ups:
        with open(os.path.join(output_dir, "contacts.json"), "w", encoding="utf-8") as stream:
            json.dump({"panels": []}, stream)
        if not spots:
            view = "perspective"

    # Imported cameras/lights are asset data, not inspection illumination.
    for obj in list(scene.objects):
        if obj.type in {"CAMERA", "LIGHT"}:
            bpy.data.objects.remove(obj, do_unlink=True)

    # The camera sees a plain grey backdrop. Everything else sees a soft sky
    # over a darker ground, so metal and gloss have something to reflect and
    # upward faces get a little more light than downward ones. The sky carries
    # most of the light and the lamps only model form, so lit faces show their
    # base colour at about 90% brightness instead of washing out.
    world = bpy.data.worlds.new("CatKit inspection world")
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    background = nodes["Background"]
    background.inputs["Strength"].default_value = 1.0
    direction = nodes.new("ShaderNodeTexCoord")
    height = nodes.new("ShaderNodeSeparateXYZ")
    links.new(direction.outputs["Generated"], height.inputs["Vector"])
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "EASE"
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (0.12, 0.12, 0.12, 1)
    ramp.color_ramp.elements[1].position = 0.75
    ramp.color_ramp.elements[1].color = (0.6, 0.6, 0.6, 1)
    to_unit = nodes.new("ShaderNodeMapRange")
    to_unit.inputs["From Min"].default_value = -1
    links.new(height.outputs["Z"], to_unit.inputs["Value"])
    links.new(to_unit.outputs["Result"], ramp.inputs["Fac"])
    camera_ray = nodes.new("ShaderNodeLightPath")
    backdrop = nodes.new("ShaderNodeMix")
    backdrop.data_type = "RGBA"
    backdrop.inputs["B"].default_value = (0.132, 0.132, 0.132, 1)
    links.new(camera_ray.outputs["Is Camera Ray"], backdrop.inputs["Factor"])
    links.new(ramp.outputs["Color"], backdrop.inputs["A"])
    links.new(backdrop.outputs["Result"], background.inputs["Color"])
    scene.world = world

    camera_data = bpy.data.cameras.new("CatKit inspection camera")
    camera = bpy.data.objects.new("CatKit inspection camera", camera_data)
    scene.collection.objects.link(camera)
    camera_data.lens = 50
    camera_data.ortho_scale = radius * 2.3
    camera_data.clip_start = max(radius * 0.001, 0.000001)
    camera_data.clip_end = radius * 12
    scene.camera = camera

    for name, offset, energy in [
        ("Key", (2, -3, 4), 175),
        ("Fill", (-3, -1, 2), 90),
        ("Rim", (1, 3, 3), 140),
    ]:
        light_data = bpy.data.lights.new(f"CatKit {name}", "AREA")
        light_data.energy = energy * radius * radius
        light_data.shape = "DISK"
        light_data.size = radius * 3
        light = bpy.data.objects.new(f"CatKit {name}", light_data)
        scene.collection.objects.link(light)
        light.location = center + Vector(offset) * radius
        light.rotation_euler = (center - light.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.engine = "CYCLES"
    # Standard shows palette colours as authored. AgX and Filmic compress
    # saturated colours toward pastel, so a neon palette was reviewed as wrong.
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.view_settings.gamma = 1
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    if view == "wireframe":
        # The exported triangles as dark lines on grey clay. Denoising would blur the lines.
        clay = bpy.data.materials.new("CatKit wireframe")
        clay.use_nodes = True
        nodes, links = clay.node_tree.nodes, clay.node_tree.links
        wire = nodes.new("ShaderNodeWireframe")
        wire.use_pixel_size = True
        wire.inputs["Size"].default_value = 1.6
        color = nodes.new("ShaderNodeMix")
        color.data_type = "RGBA"
        color.inputs["A"].default_value = (0.4, 0.4, 0.4, 1)
        color.inputs["B"].default_value = (0.02, 0.02, 0.02, 1)
        links.new(wire.outputs["Fac"], color.inputs["Factor"])
        diffuse = nodes.new("ShaderNodeBsdfDiffuse")
        links.new(color.outputs["Result"], diffuse.inputs["Color"])
        links.new(diffuse.outputs["BSDF"], nodes["Material Output"].inputs["Surface"])
        bpy.context.view_layer.material_override = clay
        scene.cycles.samples = 96
        scene.cycles.use_denoising = False
    else:
        # Dithering adds a grain pattern to flat colours after denoising.
        scene.render.dither_intensity = 0
        _cull_back_faces(scene)
    tile = 512 if view == "review" or close_ups else 768
    scene.render.resolution_x = tile
    scene.render.resolution_y = tile
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False
    directions = {
        "perspective": (1.2, -1.6, 1.0),
        # Looks up under hems, cuffs and the chin, where joins hide from level views.
        "low": (0.8, -1.3, -1.1),
        "front": (0, -1, 0),
        "side": (1, 0, 0),
        "back": (0, 1, 0),
        "left": (-1, 0, 0),
        "top": (0, 0, 1),
        "bottom": (0, 0, -1),
    }
    views = {"review": ("perspective", "front", "side", "back", "low"),
             "wireframe": ("perspective",)}.get(view, (view,))
    if close_ups and spots:
        camera_data.type = "ORTHO" if view == "portrait" else "PERSP"
        if view == "portrait":
            camera_data.ortho_scale = portrait_scale
            scene.cycles.samples = 32
        camera_data.lens = 35
        with preview_compute_device() as backend, persistent_render(scene):
            for index, spot in enumerate(spots):
                if spot.get("kind") == "atlas":
                    continue
                if view == "expressions":
                    catkit_show_expression(spot["parts"][0])
                camera.location = Vector(spot["camera"])
                camera.rotation_euler = (Vector(spot["location"]) - camera.location).to_track_quat("-Z", "Y").to_euler()
                if spot["kind"] == "overview":
                    fit_camera(camera, points)
                scene.render.filepath = os.path.join(output_dir, f"contact-{index}.png")
                backend = render_preview(scene, backend)
        if view == "expressions":
            catkit_show_expression(None)
        columns = 2 if view == "portrait" and len(spots) == 4 else 3
        layout = compose_contacts(output_dir, spots, tile, columns=columns)
        with open(os.path.join(output_dir, "contacts.json"), "w", encoding="utf-8") as stream:
            json.dump(layout, stream)
        return
    with preview_compute_device() as backend, persistent_render(scene):
        for current_view in views:
            direction = Vector(directions[current_view]).normalized()
            # The low view sits closer: its joins are small, and the head and feet may crop.
            # A staged row sets catkit_camera_distance.
            distance = 2.4 if current_view == "low" else globals().get("catkit_camera_distance", 4)
            camera.location = center + direction * radius * distance
            camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
            camera_data.type = "PERSP" if current_view in ("perspective", "low") else "ORTHO"
            if current_view == "perspective" and "catkit_camera_distance" not in globals():
                fit_camera(camera, points)
            scene.render.filepath = os.path.join(
                output_dir, f"review-{current_view}.png" if view == "review" else "preview.png"
            )
            backend = render_preview(scene, backend)
    if view == "review":
        compose_review(output_dir)
    try:
        render_close_ups(scene, camera, globals().get("catkit_paint_views") or [], output_dir, "paint")
    except Exception as error:  # The preview above is already saved; keep it.
        print(f"[CatKit preview] paint close-ups failed: {type(error).__name__}: {error}")


def fit_camera(camera, points):
    """Moves the camera, as it is turned, to where the points fill its picture with a narrow margin."""
    lens = camera.data.lens
    camera.data.lens = lens * 1.1
    coordinates = [axis for point in points for axis in point]
    camera.location = camera.camera_fit_coords(bpy.context.evaluated_depsgraph_get(), coordinates)[0]
    camera.data.lens = lens


def render_close_ups(scene, camera, spots, output_dir, prefix):
    """Close-ups the job asked for, such as catkit_paint_surface's painted places, as {prefix}.png."""
    if not spots:
        return
    camera.data.type = "PERSP"
    camera.data.lens = 35
    tile = 384
    scene.render.resolution_x = scene.render.resolution_y = tile
    for spot in spots:
        distance = (Vector(spot["camera"]) - Vector(spot["location"])).length
        camera.data.clip_start = min(camera.data.clip_start, distance * 0.01)
    with preview_compute_device() as backend, persistent_render(scene):
        for index, spot in enumerate(spots):
            camera.location = Vector(spot["camera"])
            camera.rotation_euler = (Vector(spot["location"]) - camera.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(output_dir, f"{prefix}-{index}.png")
            backend = render_preview(scene, backend)
    layout = compose_contacts(output_dir, spots, tile, prefix=prefix, name=f"{prefix}.png")
    with open(os.path.join(output_dir, f"{prefix}.json"), "w", encoding="utf-8") as stream:
        json.dump(layout, stream)


render_inspection(catkit_scene, catkit_view, catkit_output_dir)
