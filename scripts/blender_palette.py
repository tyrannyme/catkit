"""Portable palette atlas and UV helpers, injected into isolated CatKit jobs."""

import bpy
import re
import math
import hashlib
import json


_PALETTE_SIGNATURE = "catkit_palette_atlas_v1"
# Per-face world gradient axis: 0 = flat or part-local ramp, 1..3 = world X/Y/Z.
_GRADIENT_ATTRIBUTE = "catkit_palette_gradient"
_ATLAS_HEIGHT = 64
_RAMP_LOW, _RAMP_HIGH = 2.5 / _ATLAS_HEIGHT, (_ATLAS_HEIGHT - 2.5) / _ATLAS_HEIGHT


def _palette_regions(names, height):
    return {name: ((i + .5) / len(names), _RAMP_LOW, _RAMP_HIGH)
            for i, name in enumerate(names)}


def _helper_palette_image(material):
    """Recognize the authored UV-map -> image -> base-color graph."""
    if not material.use_nodes or not material.node_tree:
        return None
    for texture in material.node_tree.nodes:
        if texture.type != "TEX_IMAGE" or not texture.image:
            continue
        vector_links = texture.inputs["Vector"].links
        if not vector_links or vector_links[0].from_node.type != "UVMAP":
            continue
        if vector_links[0].from_node.uv_map != "CatKitPalette":
            continue
        if any(link.to_node.type == "BSDF_PRINCIPLED" and
               link.to_socket.name == "Base Color"
               for link in texture.outputs["Color"].links):
            return texture.image
    return None


def _existing_palette(scene, signature, pixels, size):
    """Search only material slots owned by the isolated model scene.

    Older CatKit atlases have no signature. Their exact image pixels and helper
    node graph provide a one-time migration path without touching other scenes.
    """
    seen = set()
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            material = slot.material
            if material is None or material.as_pointer() in seen:
                continue
            seen.add(material.as_pointer())
            image = _helper_palette_image(material)
            if image is None or tuple(image.size) != size or not image.has_data:
                continue
            marker = material.get(_PALETTE_SIGNATURE)
            if marker is not None and marker != signature:
                continue
            image_marker = image.get(_PALETTE_SIGNATURE)
            if image_marker is not None and image_marker != signature:
                continue
            if marker != signature or image_marker != signature:
                if len(image.pixels) != len(pixels) or any(
                    abs(a - b) > 1 / 510 + 1e-6
                    for a, b in zip(image.pixels, pixels)
                ):
                    continue
                material[_PALETTE_SIGNATURE] = signature
                image[_PALETTE_SIGNATURE] = signature
            return material, image
    return None


def _normalize_scene_palette_uvs(scene, material):
    """Bring older helper meshes to the same UV slot before reusing an atlas."""
    seen = set()
    for obj in scene.objects:
        if obj.type != "MESH" or obj.data.as_pointer() in seen:
            continue
        slots = [i for i, slot in enumerate(obj.material_slots)
                 if slot.material == material]
        if not slots or not any(face.material_index in slots for face in obj.data.polygons):
            continue
        seen.add(obj.data.as_pointer())
        if obj.data.uv_layers.get("CatKitPalette"):
            _palette_uv_layer_one(obj.data)


def _uv_values(layer):
    return [tuple(loop.uv) for loop in layer.data]


def _restore_uv_values(layer, values):
    for loop, uv in zip(layer.data, values):
        loop.uv = uv


def _has_uv_edit_state(layer):
    return any(loop.pin_uv or loop.select or loop.select_edge for loop in layer.data)


def _palette_uv_layer_one(mesh):
    """Use TEXCOORD_1 on every palette mesh; never delete an existing UV map.

    Blender's GLB exporter forks a shared material when its UV map has a
    different layer index on another mesh. Swap layer names and loop values in
    place, or append a preserved map, so original named UV contents survive.
    """
    layers = mesh.uv_layers
    if len(layers) > 1 and layers[1].name == "CatKitPalette":
        return layers[1]
    if mesh.is_editmode:
        raise ValueError("Leave edit mode before assigning palette UVs.")
    palette = layers.get("CatKitPalette")
    moved = ([layers[1]] if len(layers) > 1 else []) + ([palette] if palette else [])
    if any(_has_uv_edit_state(layer) for layer in moved):
        raise ValueError(
            "Cannot relocate a UV map with pinned or selected corners while preserving "
            "its editing state. Keep the existing UV layout and use a custom material/UV workflow instead."
        )
    if not layers:
        layers.new(name="CatKitBase", do_init=False)
    if len(layers) == 1 and palette is None:
        return layers.new(name="CatKitPalette", do_init=False)
    if len(layers) == 1:
        layers.new(name="CatKitBase", do_init=False)
    if palette is None and len(layers) >= 8:
        raise ValueError("Palette needs one free UV slot; this mesh already has eight UV maps.")
    active_name = layers.active.name if layers.active else None
    render_name = next((layer.name for layer in layers if layer.active_render), None)
    target_name = layers[1].name
    target_values = _uv_values(layers[1])
    if palette is None:
        layers[1].name = "CatKitPalette"
        preserved = layers.new(name=target_name, do_init=False)
        _restore_uv_values(preserved, target_values)
    else:
        palette_index = layers.find("CatKitPalette")
        palette_values = _uv_values(layers[palette_index])
        layers[palette_index].name = "CatKitPaletteSwap"
        layers[1].name = "CatKitPalette"
        layers[palette_index].name = target_name
        _restore_uv_values(layers[1], palette_values)
        _restore_uv_values(layers[palette_index], target_values)
    if active_name:
        layers.active = layers[active_name]
    if render_name:
        layers[render_name].active_render = True
    return layers["CatKitPalette"]


def catkit_make_palette(palette, scene=None):
    """The palette as one small texture and material, for catkit_assign_palette.

    `palette` is a saved palette, or names with their colours: {"Frame": "#808080", "Glass": "#d8d8d8"}.
    """
    if palette and "colors" not in palette:
        palette = {"colors": [{"name": name, "color": color} for name, color in palette.items()]}
    if not palette or not 2 <= len(palette.get("colors", [])) <= 32:
        raise ValueError("This build has no palette. Name one of the pack's palettes in paletteId, or pass 2..32 "
                         "named colors: {\"Frame\": \"#808080\", …}.")
    colors = palette["colors"]
    names = [entry["name"] for entry in colors]
    if len(set(name.lower() for name in names)) != len(names):
        raise ValueError("Palette color names must be unique.")

    def rgb(value):
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise ValueError("Palette colors must be #RRGGBB.")
        return tuple(int(value[i:i + 2], 16) / 255 for i in (1, 3, 5))

    ramps = [(rgb(c.get("shadow", c["color"])), rgb(c["color"]),
              rgb(c.get("highlight", c["color"]))) for c in colors]
    signature = hashlib.sha256(json.dumps(list(zip(names, ramps)),
                                          separators=(",", ":")).encode()).hexdigest()
    strip = palette.get("stripWidth", 32)
    if type(strip) is not int or strip not in (4, 32):
        raise ValueError("Palette stripWidth must be 4 or 32 pixels per color.")
    width, height = strip * len(colors), _ATLAS_HEIGHT
    pixels = []
    for y in range(height):
        t = max(0, min(1, (y - 2) / (height - 5)))
        for x in range(width):
            low, mid, high = ramps[x // strip]
            a, b, f = (low, mid, t * 2) if t <= .5 else (mid, high, t * 2 - 1)
            pixels.extend([a[i] + (b[i] - a[i]) * f for i in range(3)] + [1])
    existing = _existing_palette(scene or bpy.context.scene, signature, pixels,
                                 (width, height))
    if existing:
        material, image = existing
        _normalize_scene_palette_uvs(scene or bpy.context.scene, material)
        return {"material": material, "image": image,
                "regions": _palette_regions(names, height)}
    image = bpy.data.images.new(palette.get("name", "Palette") + " atlas", width, height)
    image.colorspace_settings.name = "sRGB"
    image.pixels.foreach_set(pixels)
    image.update()
    image.pack()
    image[_PALETTE_SIGNATURE] = signature
    material = bpy.data.materials.new(palette.get("name", "Palette"))
    material[_PALETTE_SIGNATURE] = signature
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = .85
    texture = material.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    texture.interpolation = "Linear"
    texture.extension = "EXTEND"
    uv = material.node_tree.nodes.new("ShaderNodeUVMap")
    uv.uv_map = "CatKitPalette"
    material.node_tree.links.new(uv.outputs["UV"], texture.inputs["Vector"])
    material.node_tree.links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
    return {"material": material, "image": image,
            "regions": _palette_regions(names, height)}


def catkit_assign_palette(obj, atlas, color_name, axis="Z", gradient=True, faces=None,
                          local=False):
    """Give an object, or the faces in `faces`, one palette colour; gradients follow the model's world X/Y/Z.

    The job resolves world gradients after asset code finishes, over each color's
    extent in the whole model, so parts may be moved, rotated or joined afterwards
    and touching parts of one color still meet seamlessly.
    local=True fixes the ramp to this object's current local bounds instead; it
    turns with the part and restarts on every part, so segmented trim bands.
    Keeps other UV maps and material slots. All palette faces share one material.
    A point/line UV intentionally samples the atlas: it is not a baking unwrap.
    """
    if obj.type != "MESH":
        raise ValueError("Palette assignment needs a mesh object.")
    if axis not in ("X", "Y", "Z"):
        raise ValueError("Gradient axis must be X, Y, or Z.")
    if color_name not in atlas["regions"]:
        raise ValueError(f"Unknown palette color {color_name!r}. Available colors: " + ", ".join(atlas["regions"]))
    u, low, high = atlas["regions"][color_name]
    mesh = obj.data
    indices = list(range(len(mesh.polygons))) if faces is None else list(faces)
    if any(not isinstance(i, int) or i < 0 or i >= len(mesh.polygons) for i in indices):
        raise ValueError("Palette face indices are out of range.")
    _palette_uv_layer_one(mesh)
    material = atlas["material"]
    slot = next((i for i, m in enumerate(mesh.materials) if m == material), None)
    if slot is None:
        slot = len(mesh.materials)
        mesh.materials.append(material)
    if mesh.attributes.get(_GRADIENT_ATTRIBUTE) is None:
        mesh.attributes.new(_GRADIENT_ATTRIBUTE, "INT", "FACE")
    # Creating an attribute moves the mesh's attribute layers, so a Python
    # reference to a UV map or attribute taken before reads a stale layer. Setting
    # material_index creates that attribute on a mesh without one (every face on
    # slot 0, as saved single-material meshes are), so set it before looking the
    # layers up.
    for index in indices:
        mesh.polygons[index].material_index = slot
    tags = mesh.attributes[_GRADIENT_ATTRIBUTE]
    uv = mesh.uv_layers["CatKitPalette"]
    coordinate = "XYZ".index(axis)
    tag = coordinate + 1 if gradient and not local else 0
    # World gradients get a provisional local ramp until the job resolves them.
    values = [v.co[coordinate] for v in mesh.vertices]
    minimum, span = (min(values), max(values) - min(values)) if values else (0, 0)
    for index in indices:
        face = mesh.polygons[index]
        tags.data[index].value = tag
        for loop in face.loop_indices:
            value = mesh.vertices[mesh.loops[loop].vertex_index].co[coordinate]
            t = (value - minimum) / span if gradient and span > 1e-8 else .5
            uv.data[loop].uv = (u, low + t * (high - low))
    mesh.update()


def catkit_replace_palette_color(objects, atlas, color_name, to=None):
    """Move the faces on one palette colour to the colour around them, or to `to`.

    For modelled moss, wear or stains that paint will replace: each connected
    patch of `color_name` takes the most common palette colour bordering it on
    its object (the stone under moss, the bronze under verdigris), one vote per
    bordering face, with that colour's gradient: a world gradient is resolved
    again over the model, and on a flat or local ramp the patch takes the
    border's height on the strip. A patch with no border, such as a separate
    moss mesh, takes `to` (flat, unless it had a world gradient), or stays and
    is listed when `to` is None. Returns
    {"faces": faces moved, "kept": names of objects that still have the colour}.
    """
    regions = atlas["regions"]
    for name in (color_name, to):
        if name is not None and name not in regions:
            raise ValueError(f"Unknown palette color {name!r}. Available colors: " + ", ".join(regions))
    count, material = len(regions), atlas["material"]
    names = list(regions)
    moved, kept = 0, []
    for obj in ([objects] if isinstance(objects, bpy.types.Object) else list(objects)):
        if obj.type != "MESH" or not obj.data.uv_layers.get("CatKitPalette"):
            continue
        mesh = obj.data
        slots = {i for i, m in enumerate(mesh.materials) if m == material}
        if not slots:
            continue
        uv = mesh.uv_layers["CatKitPalette"]
        tags = mesh.attributes.get(_GRADIENT_ATTRIBUTE)
        faces = {}  # face index -> (palette colour, gradient tag), for palette faces
        for face in mesh.polygons:
            if face.material_index in slots:
                strip = min(count - 1, max(0, int(uv.data[face.loop_start].uv[0] * count)))
                faces[face.index] = (names[strip], tags.data[face.index].value if tags else 0)
        by_vertex = {}
        for index in faces:
            for vertex in mesh.polygons[index].vertices:
                by_vertex.setdefault(vertex, []).append(index)
        left = {index for index, (name, _) in faces.items() if name == color_name}
        while left:
            # Grow one connected patch through shared corners, and collect its border.
            patch, border, todo = set(), {}, [left.pop()]
            while todo:
                index = todo.pop()
                patch.add(index)
                for vertex in mesh.polygons[index].vertices:
                    for other in by_vertex[vertex]:
                        if other in left:
                            left.discard(other)
                            todo.append(other)
                        elif other not in patch and faces[other][0] != color_name:
                            border.setdefault(faces[other][0], set()).add(other)
            v = None
            if border:
                # One vote per bordering face for its colour, whatever its gradient.
                target = max(border, key=lambda name: len(border[name]))
                around = border[target]
                tag_votes = {}
                for other in around:
                    tag_votes[faces[other][1]] = tag_votes.get(faces[other][1], 0) + 1
                tag = max(tag_votes, key=tag_votes.get)
                if not tag:
                    # Flat or local ramps aren't resolved later: take the border's height
                    # on the strip, or the patch would show the ramp's light or dark end.
                    heights = [uv.data[loop].uv[1] for other in around if not faces[other][1]
                               for loop in mesh.polygons[other].loop_indices]
                    v = sum(heights) / len(heights)
            elif to is not None:
                target, tag = to, faces[next(iter(patch))][1]
                v = None if tag else .5
            else:
                kept.append(obj.name)
                continue
            u = regions[target][0]
            for index in patch:
                if tags is not None:
                    tags.data[index].value = tag
                for loop in mesh.polygons[index].loop_indices:
                    # World gradients are resolved again over the new colour's extent.
                    uv.data[loop].uv = (u, uv.data[loop].uv[1] if v is None else v)
            moved += len(patch)
        mesh.update()
    return {"faces": moved, "kept": sorted(set(kept))}


def catkit_resolve_palette_gradients(scene):
    """Map world-gradient faces onto one ramp per color across the whole model.

    Each color's ramp spans that color's world extent in the model, so the roof
    keeps its full sweep while segmented or rotated trim of one color cannot
    restart it: the color depends only on world position. Faces without a world
    tag (flat, local, or authored before tags existed) keep their UVs.
    """
    placements = []
    shared = set()
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        tags = obj.data.attributes.get(_GRADIENT_ATTRIBUTE)
        if (tags is None or not obj.data.uv_layers.get("CatKitPalette")
                or not any(item.value for item in tags.data)):
            continue
        if obj.data.as_pointer() in shared:
            # A shared mesh holds one set of UVs; this placement needs its own.
            obj.data = obj.data.copy()
        shared.add(obj.data.as_pointer())
        mesh = obj.data
        tags = mesh.attributes[_GRADIENT_ATTRIBUTE]
        uv = mesh.uv_layers["CatKitPalette"]
        loops = []
        for face in mesh.polygons:
            axis = tags.data[face.index].value - 1
            if axis < 0:
                continue
            material = mesh.materials[face.material_index] if mesh.materials else None
            for loop in face.loop_indices:
                # Atlas material plus strip U identifies the named color.
                key = (material.name if material else "", round(uv.data[loop].uv[0], 5), axis)
                value = (obj.matrix_world @ mesh.vertices[mesh.loops[loop].vertex_index].co)[axis]
                loops.append((loop, key, value))
        placements.append((mesh, uv, loops))
    bounds = {}
    for _, _, loops in placements:
        for _, key, value in loops:
            low, high = bounds.get(key, (value, value))
            bounds[key] = (min(low, value), max(high, value))
    for mesh, uv, loops in placements:
        for loop, key, value in loops:
            low, high = bounds[key]
            t = (value - low) / (high - low) if high - low > 1e-8 else .5
            uv.data[loop].uv[1] = _RAMP_LOW + t * (_RAMP_HIGH - _RAMP_LOW)
        mesh.update()


def catkit_palette_part_ramps(mesh, matrix):
    """Count connected palette parts whose ramp runs across them rather than up.

    Horizontal or sloped parts whose full ramp came from their own bounds show a
    shadow-to-highlight sweep per part; in a segmented run it reads as banding.
    """
    uv = mesh.uv_layers.get("CatKitPalette")
    if uv is None:
        return 0
    tags = mesh.attributes.get(_GRADIENT_ATTRIBUTE)
    palette_slots = {i for i, material in enumerate(mesh.materials)
                     if material is not None and material.get(_PALETTE_SIGNATURE)}
    parent = list(range(len(mesh.vertices)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for edge in mesh.edges:
        a, b = find(edge.vertices[0]), find(edge.vertices[1])
        parent[a] = b
    parts = {}
    for face in mesh.polygons:
        if face.material_index not in palette_slots or (tags and tags.data[face.index].value):
            continue
        samples = parts.setdefault(find(face.vertices[0]), [])
        for loop in face.loop_indices:
            samples.append(((matrix @ mesh.vertices[mesh.loops[loop].vertex_index].co).z,
                            uv.data[loop].uv[1]))
    count = 0
    for samples in parts.values():
        vs = [v for _, v in samples]
        if max(vs) - min(vs) < (_RAMP_HIGH - _RAMP_LOW) / 2:
            continue
        zs = [z for z, _ in samples]
        z_mean, v_mean = sum(zs) / len(zs), sum(vs) / len(vs)
        z_dev = sum((z - z_mean) ** 2 for z in zs) ** .5
        v_dev = sum((v - v_mean) ** 2 for v in vs) ** .5
        follows = z_dev > 1e-6 and sum(
            (z - z_mean) * (v - v_mean) for z, v in samples) / (z_dev * v_dev) > .9
        count += not follows
    return count


def _profile_crosses(points, loop):
    """Whether a profile's line, or loop, meets itself anywhere but where one stretch joins the next."""
    def side(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    def on(a, b, c):
        return side(a, b, c) == 0 and all(min(a[k], b[k]) <= c[k] <= max(a[k], b[k]) for k in (0, 1))

    count = len(points)
    stretches = count if loop else count - 1
    for i in range(stretches):
        a, b, after = points[i], points[(i + 1) % count], points[(i + 2) % count]
        # Straight back over itself.
        ahead = (b[0] - a[0]) * (after[0] - b[0]) + (b[1] - a[1]) * (after[1] - b[1])
        if (loop or i + 2 < count) and side(a, b, after) == 0 and ahead < 0:
            return True
        for j in range(i + 2, stretches - (loop and i == 0)):
            c, d = points[j], points[(j + 1) % count]
            if side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0:
                return True
            if on(a, b, c) or on(a, b, d) or on(c, d, a) or on(c, d, b):
                return True
    return False


def catkit_profile_mesh(name, rings, segments=10, cap=True):
    """Z-up surface of revolution from (height, radius) rings along its outline: steps and recesses too.

    Use for a barrel's waist, a pot's shoulder, a column or a wheel (rotate after).
    Explicit rings put polygons at silhouette changes instead of subdividing.

    The rings follow the outline. Two at one height make a flat step, and heights that go back
    down a recess: [(0, .2), (1, .2), (1, .15), (.6, .15)] is a chimney 1 high with a hole .4
    deep. `cap` closes the first and the last ring. End on the first ring again for a ring or a
    pipe that is open right through.
    """
    if not isinstance(segments, int) or not 3 <= segments <= 128:
        raise ValueError("Use 3..128 radial segments.")
    rings = [(float(z), float(r)) for z, r in rings]
    if len(rings) < 2 or any(not math.isfinite(z) or not math.isfinite(r) or r <= 0 for z, r in rings):
        raise ValueError("Provide at least two finite (height, positive radius) rings.")
    if any(a == b for a, b in zip(rings, rings[1:])):
        raise ValueError("Two profile rings in a row are the same; leave one out.")
    closed = len(rings) > 3 and rings[0] == rings[-1]
    if closed:
        rings, cap = rings[:-1], False
    line = [(r, z) for z, r in rings]
    # The caps run to the axis.
    outline = line if closed else [(0.0, rings[0][0]), *line, (0.0, rings[-1][0])]
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(outline, [*outline[1:], outline[0]]))
    if (_profile_crosses(outline if cap else line, closed or cap)
            or (cap and rings[0][0] == rings[-1][0]) or (not area and (cap or closed))):
        raise ValueError("The profile crosses itself or encloses nothing. List (height, radius) rings along the "
                         "outline: up the outside, then inwards and down into any recess.")
    if area < 0:
        # Listed from the top: turned round, the faces point outward all the same.
        rings.reverse()
    vertices = [(radius * math.cos(i * math.tau / segments),
                 radius * math.sin(i * math.tau / segments), z)
                for z, radius in rings for i in range(segments)]
    count = len(rings)
    faces = [(j * segments + i, j * segments + (i + 1) % segments,
              (j + 1) % count * segments + (i + 1) % segments, (j + 1) % count * segments + i)
             for j in range(count if closed else count - 1) for i in range(segments)]
    if cap:
        faces += [tuple(reversed(range(segments))),
                  tuple(range((count - 1) * segments, count * segments))]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj
