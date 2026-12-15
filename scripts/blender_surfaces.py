"""Polished-stylized surface helpers for CatKit jobs.

catkit_soften rounds an object's edges, catkit_detail_uvs gives it UVs in metres,
and catkit_detail_material makes a Principled material whose fine surface detail
(grain, weave, dimples) lives in a tiling normal map. The maps are generated
here with numpy from filtered noise, so they tile by construction, need no
downloads or paid images, and export to GLB as ordinary images.
"""

import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc


CATKIT_SURFACES = {
    # Kind: default tile size in metres, normal strength, roughness, metallic,
    # and how strongly the height darkens the base colour.
    "wood": (0.5, 0.6, 0.6, 0.0, 0.32),
    "planks": (1.0, 0.8, 0.65, 0.0, 0.32),
    "fabric": (0.08, 0.6, 0.85, 0.0, 0.12),
    "stone": (0.6, 1.0, 0.8, 0.0, 0.2),
    "metal": (0.4, 0.15, 0.25, 1.0, 0.03),
    "brushed": (0.25, 0.3, 0.35, 1.0, 0.04),
    "leather": (0.2, 0.5, 0.6, 0.0, 0.1),
    "skin": (0.3, 0.25, 0.5, 0.0, 0.06),
    "plastic": (0.4, 0.12, 0.35, 0.0, 0.03),
    "fibre": (0.3, 0.5, 0.6, 0.0, 0.15),
}


def _periodic_noise(rng, size, low, high, stretch=(1.0, 1.0)):
    """Band-limited noise that wraps at its edges, scaled to [-1, 1].

    low/high are wave counts across the tile; stretch squeezes frequencies
    along one axis, so stretch=(1, 0.15) gives streaks running along V.
    """
    field = np.fft.fft2(rng.standard_normal((size, size)))
    fy = np.fft.fftfreq(size)[:, None] * size / stretch[1]
    fx = np.fft.fftfreq(size)[None, :] * size / stretch[0]
    radius = np.sqrt(fx * fx + fy * fy)
    band = np.exp(-((radius - (low + high) / 2) / max(high - low, 1e-6)) ** 2 * 2)
    band[radius < low * 0.5] = 0
    noise = np.real(np.fft.ifft2(field * band))
    return noise / (np.abs(noise).max() or 1)


def _wrapped(delta):
    return (delta + 0.5) % 1 - 0.5


def _grain(rng, size, u, v, lines, knots):
    """Stylized painted wood grain: sparse wavy lines along V that bend around knots."""
    phase = u * lines + _periodic_noise(rng, size, 1, 3, (1, 0.3)) * 0.8
    knot_rings = np.zeros_like(u)
    for _ in range(knots):
        cu, cv = rng.random(2)
        du, dv = _wrapped(u - cu), _wrapped(v - cv) * 0.45
        radius = np.sqrt(du * du + dv * dv)
        width = rng.uniform(0.025, 0.045)
        # Lines swell around the knot like real grain, and the knot shows rings.
        phase += np.sign(du) * np.exp(-(radius / (width * 2.2)) ** 2) * lines * width * 1.6
        knot_rings = np.maximum(knot_rings, np.exp(-(radius / width) ** 2) * (0.5 + 0.5 * np.cos(radius / width * 9)))
    distance = np.abs((phase % 1) - 0.5) * 2
    line = np.clip(1 - distance / 0.16, 0, 1) ** 1.5
    fibres = _periodic_noise(rng, size, 40, 90, (1, 0.06))
    return np.clip(0.55 - 1.4 * line - 1.2 * knot_rings + 0.12 * fibres, -1, 1)


def _height(kind, size, seed):
    rng = np.random.default_rng(seed)
    v, u = np.mgrid[0:size, 0:size] / size
    if kind == "wood":
        return _grain(rng, size, u, v, lines=9, knots=2)
    if kind == "planks":
        # Three boards across U, each with its own grain, and a groove between them.
        board = (u * 3 + 0.5) % 1
        groove = np.clip(np.minimum(board, 1 - board) / 0.025, 0, 1) ** 0.5
        grain = _grain(rng, size, u, v, lines=18, knots=3)
        return groove * 1.4 - 1 + 0.6 * grain * groove
    if kind == "fabric":
        # Plain weave: threads alternate over and under in a checker.
        threads = 16
        x, y = u * threads, v * threads
        over = ((np.floor(x) + np.floor(y)) % 2) == 0
        along_u = np.sin(math.pi * (x % 1)) ** 2 * np.sin(math.pi * (y % 1)) ** 0.5
        along_v = np.sin(math.pi * (y % 1)) ** 2 * np.sin(math.pi * (x % 1)) ** 0.5
        weave = np.where(over, along_u, along_v)
        return weave * 1.6 - 0.8 + 0.2 * _periodic_noise(rng, size, 40, 80)
    if kind == "stone":
        # Rounded lumps with crisp cracks between them.
        lumps = _periodic_noise(rng, size, 3, 6)
        cracks = 1 - np.abs(_periodic_noise(rng, size, 4, 8)) ** 0.25
        return 0.6 * lumps - 0.9 * np.clip(cracks - 0.55, 0, 1) * 2 + 0.15 * _periodic_noise(rng, size, 30, 60)
    if kind == "metal":
        # Broad, soft hammered dimples: polished metal should still mirror its surroundings.
        return -np.abs(_periodic_noise(rng, size, 3, 6)) ** 0.8
    if kind == "brushed":
        return _periodic_noise(rng, size, 60, 160, (1, 0.03))
    if kind == "leather":
        return -np.abs(_periodic_noise(rng, size, 10, 18)) ** 0.5 + 0.2 * _periodic_noise(rng, size, 40, 80)
    if kind == "skin":
        return 0.6 * _periodic_noise(rng, size, 8, 16) + 0.4 * _periodic_noise(rng, size, 40, 90)
    if kind == "fibre":
        # Soft streaks along V, as in a mushroom stem or a stalk.
        return 0.7 * _periodic_noise(rng, size, 12, 30, (1, 0.05)) + 0.3 * _periodic_noise(rng, size, 3, 8, (1, 0.2))
    if kind == "plastic":
        return _periodic_noise(rng, size, 4, 10)
    raise ValueError(f"Unknown surface kind {kind!r}; use one of {', '.join(CATKIT_SURFACES)}.")


def _image(name, pixels, colorspace, alpha=False):
    size = pixels.shape[0]
    image = bpy.data.images.new(name, size, size, alpha=alpha)
    image.colorspace_settings.name = colorspace
    # Blender stores rows bottom-up; the maps tile, so orientation only matters
    # for direction, which the UVs set.
    image.pixels.foreach_set(pixels.astype(np.float32).ravel())
    image.pack()
    return image


def _srgb(linear):
    """Encode scene-linear values for an 8-bit sRGB image, whose pixels Blender stores encoded."""
    linear = np.clip(linear, 0, 1)
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)


def _named_color(value, palette):
    """A project palette colour name, "Name.shadow" or "Name.highlight", as display hex."""
    if not isinstance(value, str) or value.startswith("#"):
        return value
    name, dot, tone = value.rpartition(".")
    if not dot:
        name, tone = value, "color"
    key = {"color": "color", "base": "color", "shadow": "shadow", "highlight": "highlight"}.get(tone.lower())
    for entry in (palette or {}).get("colors", []):
        if key and entry["name"].lower() == name.lower():
            return entry.get(key) or entry["color"]
    names = ", ".join(entry["name"] for entry in (palette or {}).get("colors", []))
    raise ValueError(f"Unknown colour {value!r}. Use '#rrggbb'"
                     + (f", or a palette colour with an optional .shadow or .highlight: {names}." if names
                        else ", or pass paletteId to use the project palette's colour names."))


def _linear(color):
    """Convert a display hex or sRGB 0-1 tuple to scene-linear RGB."""
    if isinstance(color, str):
        value = color.lstrip("#")
        color = tuple(int(value[index:index + 2], 16) / 255 for index in (0, 2, 4))
    return [channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
            for channel in color[:3]]


def catkit_detail_material(name, color, kind, tile=None, strength=None, roughness=None,
                           metallic=None, seed=0, size=512):
    """A Principled material with tiling detail: `kind` is wood, planks, fabric, stone,
    metal, brushed, leather, skin, plastic or fibre.

    `color` is a display hex such as "#c8873a" or an sRGB tuple. `tile` is how
    many metres one repeat of the pattern covers on a mesh with catkit_detail_uvs.
    The height also darkens the base colour slightly in grooves, so the detail
    still reads where the normal map is too fine to see.
    """
    if kind not in CATKIT_SURFACES:
        raise ValueError(f"Unknown surface kind {kind!r}; use one of {', '.join(CATKIT_SURFACES)}.")
    default_tile, default_strength, default_roughness, default_metallic, tint = CATKIT_SURFACES[kind]
    tile = default_tile if tile is None else float(tile)
    if not 0.005 <= tile <= 20:
        raise ValueError("tile is metres per repeat, between 0.005 and 20.")
    height = _height(kind, size, seed)
    # Slopes from wrapped differences keep the normal map seamless.
    slope = 4.0
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * slope
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * slope
    normal = np.stack([-dx, -dy, np.ones_like(height)], axis=-1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    normal_pixels = np.concatenate([normal * 0.5 + 0.5, np.ones((size, size, 1))], axis=-1)
    base = np.array(_linear(color))
    shade = 1 - tint * (0.5 - 0.5 * height)
    # Shade in linear light, then encode: byte images keep sRGB-encoded pixels.
    color_pixels = np.concatenate([_srgb(base[None, None, :] * shade[..., None]), np.ones((size, size, 1))],
                                  axis=-1)

    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = default_roughness if roughness is None else roughness
    shader.inputs["Metallic"].default_value = default_metallic if metallic is None else metallic
    coords = nodes.new("ShaderNodeUVMap")
    coords.uv_map = "CatKitDetail"
    mapping = nodes.new("ShaderNodeMapping")
    mapping.vector_type = "POINT"
    # A scale of exactly 1 isn't exported, and the pack rules know a tiling surface by it.
    repeats = 1 / tile if tile != 1 else 1.0001
    mapping.inputs["Scale"].default_value = (repeats, repeats, 1)
    links.new(coords.outputs["UV"], mapping.inputs["Vector"])
    albedo = nodes.new("ShaderNodeTexImage")
    albedo.image = _image(f"{name} color", color_pixels, "sRGB")
    links.new(mapping.outputs["Vector"], albedo.inputs["Vector"])
    links.new(albedo.outputs["Color"], shader.inputs["Base Color"])
    bump = nodes.new("ShaderNodeTexImage")
    bump.image = _image(f"{name} normal", normal_pixels, "Non-Color")
    links.new(mapping.outputs["Vector"], bump.inputs["Vector"])
    normal_map = nodes.new("ShaderNodeNormalMap")
    normal_map.uv_map = "CatKitDetail"
    normal_map.inputs["Strength"].default_value = default_strength if strength is None else strength
    links.new(bump.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], shader.inputs["Normal"])
    return material


def catkit_detail_uvs(obj, along="Z"):
    """Box-project UVs in metres into the CatKitDetail layer, the first UV map.

    Each face takes the two world axes its normal is least aligned with, so
    texel density is even everywhere. `along` is the world axis that pattern
    V follows where a face allows it: wood grain and brushing run along V.
    Run this after any modifiers that rebuild the mesh, such as Remesh.
    """
    axis = "XYZ".index(along.upper())
    # Transforms assigned in code reach matrix_world only after an update.
    bpy.context.view_layer.update()
    mesh = obj.data
    matrix = obj.matrix_world.copy()
    # Normals follow the inverse transpose, which stays right under non-uniform scale.
    normals = matrix.to_3x3().inverted_safe().transposed()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    layer = bm.loops.layers.uv.get("CatKitDetail") or bm.loops.layers.uv.new("CatKitDetail")
    for face in bm.faces:
        normal = normals @ face.normal
        facing = max(range(3), key=lambda index: abs(normal[index]))
        u_axis, v_axis = [index for index in range(3) if index != facing]
        if u_axis == axis:
            u_axis, v_axis = v_axis, u_axis
        for loop in face.loops:
            point = matrix @ loop.vert.co
            loop[layer].uv = (point[u_axis], point[v_axis])
    bm.to_mesh(mesh)
    bm.free()
    return obj


def catkit_soften(obj, radius, segments=3, angle=40):
    """Round every edge sharper than `angle` degrees and shade the object smooth.

    `radius` is in metres; pick it from the part's size, typically 5-15% of its
    thinnest dimension for a chunky toy look. Flat faces stay flat and the
    rounded edges catch highlights. The bevel is a live modifier, applied on export.
    """
    _bake_non_uniform_scale(obj)
    bpy.context.view_layer.update()
    # A bevel keeps one radius only if the world transform is a rotation times
    # one scale, possibly mirrored: AᵀA must be a multiple of the identity.
    linear = obj.matrix_world.to_3x3()
    gram = linear.transposed() @ linear
    square = sum(gram[index][index] for index in range(3)) / 3
    if any(abs(gram[row][column] - (square if row == column else 0)) > 1e-4 * square
           for row in range(3) for column in range(3)):
        raise ValueError(f"{obj.name} inherits a non-uniform scale or shear from its parents, so a bevel "
                         "can't keep one radius. Scale the parents uniformly or model the size into the mesh.")
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    bevel = obj.modifiers.new("CatKit soften", "BEVEL")
    bevel.width = radius / math.sqrt(square)
    bevel.segments = segments
    bevel.limit_method = "ANGLE"
    bevel.angle_limit = math.radians(angle)
    bevel.use_clamp_overlap = True
    bevel.harden_normals = True
    weighted = obj.modifiers.new("CatKit soften normals", "WEIGHTED_NORMAL")
    weighted.keep_sharp = True
    return obj


def _bake_non_uniform_scale(obj):
    """Move a non-uniform own scale into the mesh, keeping children where they are.

    A uniform scale, mirrored or not, stays on the object: the bevel width
    divides by it. Existing modifiers measure in local units, so baking under
    them would change their result; those objects are refused instead.
    """
    scale = obj.scale.copy()
    magnitudes = [abs(value) for value in scale]
    if max(magnitudes) - min(magnitudes) <= 1e-6 * max(magnitudes):
        return
    if len(obj.modifiers):
        raise ValueError(f"{obj.name} has a non-uniform scale and modifiers. Apply them with "
                         "catkit_apply_modifiers(obj) or model the size into the mesh before softening.")
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    matrix = Matrix.Diagonal((*scale, 1))
    obj.data.transform(matrix, shape_keys=True)
    if scale.x * scale.y * scale.z < 0:
        obj.data.flip_normals()
    for child in obj.children:
        child.matrix_parent_inverse = matrix @ child.matrix_parent_inverse
    obj.scale = (1, 1, 1)


def catkit_apply_modifiers(obj):
    """Bake an object's modifier stack into its mesh, without editor context."""
    if obj.data.shape_keys and len(obj.data.shape_keys.key_blocks) > 1:
        raise RuntimeError(f"Baking {obj.name}'s modifiers would lose its expressions. "
                           "Call catkit_apply_modifiers before catkit_add_expression.")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph), preserve_all_data_layers=True,
                                           depsgraph=depsgraph)
    old = obj.data
    obj.modifiers.clear()
    obj.data = mesh
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return obj


def _paint_segment_distance(x, y, start, end):
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = dx * dx + dy * dy or 1e-12
    t = np.clip(((x - start[0]) * dx + (y - start[1]) * dy) / length, 0, 1)
    return np.hypot(x - (start[0] + t * dx), y - (start[1] + t * dy)), t


def _paint_shape(shape, x, y, pixel):
    """One shape's coverage (0-1) and colour at points x, y (arrays of one shape).

    `pixel` is the antialiasing width in the same units as x and y.
    """
    soft = max(float(shape.get("soft", 0)), pixel)
    if "ellipse" in shape:
        cx, cy, rx, ry = shape["ellipse"]
        angle = math.radians(shape.get("angle", 0))
        along = (x - cx) * math.cos(angle) + (y - cy) * math.sin(angle)
        across = (y - cy) * math.cos(angle) - (x - cx) * math.sin(angle)
        distance = (np.hypot(along / rx, across / ry) - 1) * min(rx, ry)
        reach = math.hypot(rx * math.sin(angle), ry * math.cos(angle))
        low, high = cy - reach, cy + reach
    elif "stroke" in shape:
        points = shape["stroke"]
        if len(points) < 2:
            raise ValueError("A stroke needs at least two points.")
        widths = shape.get("width", 0.01)
        widths = list(widths) if isinstance(widths, (list, tuple)) else [widths] * len(points)
        if len(widths) != len(points):
            raise ValueError("A stroke's width list needs one width per point.")
        distance = np.full(np.shape(x), np.inf)
        for index in range(len(points) - 1):
            d, t = _paint_segment_distance(x, y, points[index], points[index + 1])
            distance = np.minimum(distance, d - (widths[index] * (1 - t) + widths[index + 1] * t) / 2)
        low = min(point[1] for point in points) - max(widths) / 2
        high = max(point[1] for point in points) + max(widths) / 2
    elif "polygon" in shape:
        points = shape["polygon"]
        inside = np.zeros(np.shape(x), bool)
        edge = np.full(np.shape(x), np.inf)
        for index in range(len(points)):
            start, end = points[index], points[(index + 1) % len(points)]
            crossing = (start[1] > y) != (end[1] > y)
            at = (end[0] - start[0]) * (y - start[1]) / ((end[1] - start[1]) or 1e-12) + start[0]
            inside ^= crossing & (x < at)
            edge = np.minimum(edge, _paint_segment_distance(x, y, start, end)[0])
        distance = np.where(inside, -edge, edge)
        low, high = min(point[1] for point in points), max(point[1] for point in points)
    else:
        raise ValueError("Each shape needs an ellipse, stroke or polygon.")
    coverage = (np.clip(0.5 - distance / soft, 0, 1) * float(shape.get("alpha", 1)))[..., None]
    color = np.array(_linear(shape["color"]))
    if "to" in shape:
        mix = np.clip((y - low) / ((high - low) or 1e-9), 0, 1)[..., None]
        color = color * (1 - mix) + np.array(_linear(shape["to"])) * mix
    return coverage, color


def _paint_box(shape, pixel):
    """The box (left, right, bottom, top) outside which a shape paints nothing, or None for no limit."""
    margin = max(float(shape.get("soft", 0)), pixel) / 2 + pixel
    if "ellipse" in shape:
        cx, cy, rx, ry = shape["ellipse"]
        angle = math.radians(shape.get("angle", 0))
        # The soft edge is measured across the short side, so it reaches further along the long one.
        grown = 1 + margin / max(min(abs(rx), abs(ry)), 1e-9)
        across = grown * math.hypot(rx * math.cos(angle), ry * math.sin(angle))
        up = grown * math.hypot(rx * math.sin(angle), ry * math.cos(angle))
        return cx - across, cx + across, cy - up, cy + up
    points = shape.get("stroke") or shape.get("polygon")
    if not points:
        return None
    if "stroke" in shape:
        widths = shape.get("width", 0.01)
        margin += max(widths if isinstance(widths, (list, tuple)) else [widths]) / 2
    xs, ys = [point[0] for point in points], [point[1] for point in points]
    return min(xs) - margin, max(xs) + margin, min(ys) - margin, max(ys) + margin


# The weights a patch's first and last edges cross the skin at, as its expression rises.
_FACE_FIRST, _FACE_LAST = 0.25, 0.9
# Pixels of empty atlas between patches, so filtering doesn't pick up a neighbour.
_FACE_GUTTER = 4
# Faces this close to flat merge, so a dense head doesn't make a dense patch.
_FACE_FLAT = math.radians(2)
# Points around a patch's box that it samples the skin at.
_FACE_SKIN_SAMPLES = 24


class CatkitFaceLayer:
    """Painted states for a face: lids that close, mouths that open, brows that drop.

    Paint can't bend: squash the surface under a painted eye and the lash line shreds. So
    each state is its own patch, cut from the head's own front faces, so nothing of the head
    can poke through it whatever its shape, and painted in the head decal's coordinates. At
    rest it lies under the skin, tilted so one edge is shallow and the other deep; its
    expression lifts it straight out, so it wipes across from the shallow edge over the
    paint beneath. They are plain morph targets, so they work in every engine. Call patch()
    for each state and save() once, which returns the mesh to attach to the head bone. box
    and shapes use the decal's coordinates: 0-1 across rect, y up."""

    def __init__(self, head, rect, name="Face", size=1024, lift=None, roughness=None):
        if getattr(head, "type", None) != "MESH":
            raise ValueError("catkit_face_layer needs the head's mesh object.")
        if len(rect) != 4 or rect[1] <= rect[0] or rect[3] <= rect[2]:
            raise ValueError("rect is (x min, x max, z min, z max): the head's front extent, as for a decal.")
        if not 64 <= size <= 2048:
            raise ValueError("size is the pixels across rect, 64 to 2048.")
        self.head, self.rect, self.name, self.size = head, tuple(rect), name, size
        self.lift = 0.0015 * (rect[1] - rect[0]) if lift is None else float(lift)
        self.roughness = roughness
        self.patches = []

    def patch(self, names, box, shapes, grow="down"):
        """One painted state, opened by the expression or expressions it names.

        box is (u min, u max, v min, v max). grow is the way it appears: "down" from its top
        edge, as a lid closes, "up" from its bottom edge, or "open" from its middle, as a
        mouth does. A shape's colour "skin" is the head's own colour around the box, so a lid
        matches. Name a patch in several expressions, such as blink and blink_l, to share it;
        it lifts twice as far if both are on."""
        names = [names] if isinstance(names, str) else list(names)
        if not names or not all(isinstance(name, str) and _CLIP_NAME.match(name) for name in names):
            raise ValueError(f"Patch expressions {names!r} must start with a letter and use up to 40 letters, digits, _ or -.")
        if grow not in ("down", "up", "open"):
            raise ValueError("grow is down, up or open.")
        low_u, high_u, low_v, high_v = box
        if not (0 <= low_u < high_u <= 1 and 0 <= low_v < high_v <= 1):
            raise ValueError(f"Patch box {box!r} must be (u min, u max, v min, v max) from 0 to 1.")
        if not shapes:
            raise ValueError("A patch needs shapes to paint.")
        self.patches.append({"names": names, "box": (low_u, high_u, low_v, high_v), "shapes": list(shapes), "grow": grow})
        return self

    def _scene_xz(self, u, v):
        x_low, x_high, z_low, z_high = self.rect
        return x_low + u * (x_high - x_low), z_low + v * (z_high - z_low)

    def _front_ray(self, tree, x, z):
        """The head's first surface along a ray from the front, in the scene: location, normal, face."""
        location, normal, index, _ = tree.ray_cast(Vector((x, self._front, z)), Vector((0, 1, 0)))
        return (location, normal, index) if location is not None else None

    def _surface_shader(self, face):
        """The head's Principled BSDF on a face, and the image its base colour reads, if any."""
        slots = self.head.material_slots
        material = slots[face.material_index].material if face.material_index < len(slots) else None
        if material is None or not material.use_nodes or not material.node_tree:
            return None, None
        bsdf = next((node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            return None, None
        pending, seen = [bsdf.inputs["Base Color"]], set()
        while pending:
            for link in pending.pop().links:
                node = link.from_node
                if node in seen:
                    continue
                seen.add(node)
                if node.type == "TEX_IMAGE" and node.image:
                    return bsdf, node
                pending += [socket for socket in node.inputs if socket.is_linked]
        return bsdf, None

    def _skin(self, bm, tree, box):
        """The head's colour around a box, as a display hex: the median, so paint it crosses doesn't count."""
        faces = bm.faces
        faces.ensure_lookup_table()
        low_u, high_u, low_v, high_v = box
        colors = []
        for index in range(_FACE_SKIN_SAMPLES):
            # Around the box's edge, where skin is, not over the feature it covers.
            step = index / _FACE_SKIN_SAMPLES * 4
            side, along = int(step), step % 1
            u, v = ((low_u + along * (high_u - low_u), low_v), (high_u, low_v + along * (high_v - low_v)),
                    (high_u - along * (high_u - low_u), high_v), (low_u, high_v - along * (high_v - low_v)))[side]
            hit = self._front_ray(tree, *self._scene_xz(u, v))
            if hit is None:
                continue
            face = faces[hit[2]]
            bsdf, texture = self._surface_shader(face)
            if bsdf is None:
                continue
            if texture is None:
                colors.append(_srgb(np.array(bsdf.inputs["Base Color"].default_value[:3])))
                continue
            vector = texture.inputs["Vector"]
            source = vector.links[0].from_node if vector.is_linked else None
            layer = bm.loops.layers.uv.get(source.uv_map) if source is not None and source.type == "UVMAP" else None
            layer = layer or bm.loops.layers.uv.active
            if layer is None:
                continue
            weights = poly_3d_calc([loop.vert.co for loop in face.loops], hit[0])
            uv = sum((loop[layer].uv * weight for loop, weight in zip(face.loops, weights)), Vector((0, 0)))
            image = texture.image
            width, height = image.size
            x, y = int((uv.x % 1) * width) % width, int((uv.y % 1) * height) % height
            start = (y * width + x) * image.channels
            colors.append(np.array(self._pixels(image)[start:start + 3]))
        if not colors:
            raise ValueError("A patch asks for the colour \"skin\", but the head has no colour to read around its box: "
                             "give the head a material with a Base Color, or name a hex.")
        red, green, blue = np.clip(np.median(colors, axis=0), 0, 1)
        return "#%02x%02x%02x" % (round(red * 255), round(green * 255), round(blue * 255))

    def _pixels(self, image):
        cached = self._image_pixels.get(image.name)
        if cached is None:
            cached = np.empty(len(image.pixels), dtype=np.float32)
            image.pixels.foreach_get(cached)
            self._image_pixels[image.name] = cached
        return cached

    def _atlas(self, bm, tree):
        """Paint every patch into one image, returning it and each patch's UV rectangle."""
        aspect = (self.rect[3] - self.rect[2]) / (self.rect[1] - self.rect[0])
        cells = [(max(8, math.ceil((patch["box"][1] - patch["box"][0]) * self.size)),
                  max(8, math.ceil((patch["box"][3] - patch["box"][2]) * self.size * aspect))) for patch in self.patches]
        side = 128
        while True:
            placed, x, y, shelf = [], _FACE_GUTTER, _FACE_GUTTER, 0
            for width, height in cells:
                if x + width + _FACE_GUTTER > side:
                    x, y, shelf = _FACE_GUTTER, y + shelf + _FACE_GUTTER, 0
                placed.append((x, y))
                x, shelf = x + width + _FACE_GUTTER, max(shelf, height)
            if y + shelf + _FACE_GUTTER <= side and all(width + 2 * _FACE_GUTTER <= side for width, _ in cells):
                break
            side *= 2
            if side > 4096:
                raise ValueError("The face patches don't fit a 4096 pixel atlas. Lower size or use smaller boxes.")
        canvas = np.zeros((side, side, 4))
        rectangles = []
        for patch, (width, height), (x, y) in zip(self.patches, cells, placed):
            low_u, high_u, low_v, high_v = patch["box"]
            rows, columns = np.mgrid[0:height, 0:width] + 0.5
            u = low_u + columns / width * (high_u - low_u)
            v = low_v + rows / height * (high_v - low_v)
            shapes = patch["shapes"]
            if any(shape.get("color") == "skin" for shape in shapes):
                skin = self._skin(bm, tree, patch["box"])
                shapes = [{**shape, "color": skin} if shape.get("color") == "skin" else shape for shape in shapes]
            color = np.broadcast_to(np.array(_linear(shapes[0]["color"])), (height, width, 3)).copy()
            alpha = np.zeros((height, width, 1))
            for shape in shapes:
                coverage, painted = _paint_shape(shape, u, v, 1 / self.size)
                color = color * (1 - coverage) + painted * coverage
                alpha = 1 - (1 - alpha) * (1 - coverage)
            canvas[y:y + height, x:x + width] = np.concatenate([_srgb(color), alpha], axis=-1)
            rectangles.append(((x / side, y / side), ((x + width) / side, (y + height) / side)))
        image = bpy.data.images.new(f"{self.name} states", side, side, alpha=True)
        image.colorspace_settings.name = "sRGB"
        image.pixels.foreach_set(canvas.astype(np.float32).ravel())
        image.pack()
        return image, rectangles

    def _material(self, image, bm, tree):
        material = bpy.data.materials.new(f"{self.name} states")
        material.use_nodes = True
        nodes, links = material.node_tree.nodes, material.node_tree.links
        bsdf = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image
        links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
        # Alpha rounded to 0 or 1 is what exports as alphaMode MASK.
        rounded = nodes.new("ShaderNodeMath")
        rounded.operation = "ROUND"
        links.new(texture.outputs["Alpha"], rounded.inputs[0])
        links.new(rounded.outputs["Value"], bsdf.inputs["Alpha"])
        roughness = self.roughness
        if roughness is None:
            # As shiny as the skin, or a lid shows by its highlight.
            bm.faces.ensure_lookup_table()
            low_u, high_u, low_v, high_v = self.patches[0]["box"]
            hit = self._front_ray(tree, *self._scene_xz((low_u + high_u) / 2, (low_v + high_v) / 2))
            head_bsdf = self._surface_shader(bm.faces[hit[2]])[0] if hit else None
            roughness = head_bsdf.inputs["Roughness"].default_value if head_bsdf else 0.7
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Specular IOR Level"].default_value = 0.5
        material.use_backface_culling = True
        return material

    def _cut(self, bm, tree, patch):
        """The head's front faces inside a patch's box, as a copy in the scene's coordinates."""
        low_u, high_u, low_v, high_v = patch["box"]
        x_low, z_low = self._scene_xz(low_u, low_v)
        x_high, z_high = self._scene_xz(high_u, high_v)
        cut = bm.copy()
        cuts = [((x_low, 0, 0), (1, 0, 0), True), ((x_high, 0, 0), (1, 0, 0), False),
                ((0, 0, z_low), (0, 0, 1), True), ((0, 0, z_high), (0, 0, 1), False)]
        if patch["grow"] == "open":
            # The wipe opens from this line, so it needs an edge along it.
            cuts.append(((0, 0, (z_low + z_high) / 2), (0, 0, 1), None))
        for point, normal, keep_positive in cuts:
            bmesh.ops.bisect_plane(cut, geom=cut.verts[:] + cut.edges[:] + cut.faces[:], dist=1e-6,
                                   plane_co=point, plane_no=normal,
                                   clear_inner=keep_positive is True, clear_outer=keep_positive is False)
        cut.normal_update()
        # What a ray from the front meets first, not what a face's normal says: a mirrored
        # or inside-out head has its normals backward.
        behind, away = [], []
        for face in cut.faces:
            centre = face.calc_center_median()
            hit = self._front_ray(tree, centre.x, centre.z) if abs(face.normal.y) > 1e-3 else None
            if hit is None or hit[0].y < centre.y - 1e-3 * (self.rect[1] - self.rect[0]):
                behind.append(face)
            elif face.normal.y > 0:
                away.append(face)
        bmesh.ops.reverse_faces(cut, faces=away)
        bmesh.ops.delete(cut, geom=behind, context="FACES_ONLY")
        bmesh.ops.delete(cut, geom=[vertex for vertex in cut.verts if not vertex.link_faces], context="VERTS")
        if patch["grow"] != "open":
            bmesh.ops.dissolve_limit(cut, angle_limit=_FACE_FLAT, verts=cut.verts[:], edges=cut.edges[:],
                                     use_dissolve_boundaries=False)
        bmesh.ops.triangulate(cut, faces=[face for face in cut.faces if len(face.verts) > 4])
        cut.normal_update()
        if not cut.faces:
            raise ValueError(f"Patch {patch['names'][0]}'s box covers no front faces of the head. "
                             "Check it against rect, which should be the head's front extent.")
        return cut

    def save(self):
        """Build the patches and return the mesh that holds them, to attach to the head bone."""
        if not self.patches:
            raise ValueError("The face layer has no patches.")
        self._image_pixels = {}
        depsgraph = bpy.context.evaluated_depsgraph_get()
        scene = self.head.users_scene[0]
        # Running the layer again, as a later stage of a saved scene may, replaces it.
        old = scene.objects.get(self.name)
        if old is not None and old is not self.head:
            old_mesh = old.data if old.type == "MESH" else None
            bpy.data.objects.remove(old, do_unlink=True)
            if old_mesh is not None and old_mesh.users == 0:
                bpy.data.meshes.remove(old_mesh)
        bm = bmesh.new()
        try:
            bm.from_object(self.head, depsgraph)
            bm.transform(self.head.matrix_world)
            bm.normal_update()
            tree = BVHTree.FromBMesh(bm)
            reach = 4 * max(self.rect[1] - self.rect[0], self.rect[3] - self.rect[2])
            self._front = min(vertex.co.y for vertex in bm.verts) - reach
            image, rectangles = self._atlas(bm, tree)
            material = self._material(image, bm, tree)
            rests, opens, faces, smooth, uvs, owners = [], [], [], [], [], []
            for patch, (uv_low, uv_high) in zip(self.patches, rectangles):
                low_u, high_u, low_v, high_v = patch["box"]
                x_low, z_low = self._scene_xz(low_u, low_v)
                x_high, z_high = self._scene_xz(high_u, high_v)
                cut = self._cut(bm, tree, patch)
                try:
                    first = len(rests)
                    cut.verts.index_update()
                    for vertex in cut.verts:
                        s = (vertex.co.x - x_low) / (x_high - x_low)
                        t = (vertex.co.z - z_low) / (z_high - z_low)
                        # 0 for the edge that appears first, 1 for the last.
                        order = {"down": 1 - t, "up": t, "open": abs(2 * t - 1)}[patch["grow"]]
                        crossing = _FACE_FIRST + (_FACE_LAST - _FACE_FIRST) * order
                        rests.append(vertex.co - vertex.normal * (self.lift * crossing / (1 - crossing)))
                        opens.append(vertex.co + vertex.normal * self.lift)
                        uvs.append((uv_low[0] + s * (uv_high[0] - uv_low[0]), uv_low[1] + t * (uv_high[1] - uv_low[1])))
                        owners.append(patch["names"])
                    for face in cut.faces:
                        faces.append(tuple(first + vertex.index for vertex in face.verts))
                        smooth.append(face.smooth)
                finally:
                    cut.free()
        finally:
            bm.free()
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata([tuple(point) for point in rests], [], faces)
        layer = mesh.uv_layers.new(name="UVMap")
        for loop in mesh.loops:
            layer.data[loop.index].uv = uvs[loop.vertex_index]
        mesh.materials.append(material)
        mesh.polygons.foreach_set("use_smooth", smooth)
        mesh.update()
        obj = bpy.data.objects.new(self.name, mesh)
        scene.collection.objects.link(obj)
        obj.shape_key_add(name="Basis", from_mix=False)
        for name in sorted({name for patch in self.patches for name in patch["names"]}):
            block = obj.shape_key_add(name=name, from_mix=False)
            for index, owner in enumerate(owners):
                if name in owner:
                    block.data[index].co = opens[index]
        return obj


def catkit_face_layer(head, rect, name="Face", size=1024, lift=None, roughness=None):
    """Painted face states, such as a blink, that open over the head's own paint. See CatkitFaceLayer."""
    return CatkitFaceLayer(head, rect, name, size, lift, roughness)

def catkit_paint_image(name, shapes, size=1024, background="#ffffff", palette=None):
    """Paint flat artwork into an image: faces and eyes, emblems, tattoos, labels,
    and with background=None the cut-out leaves, blades and fronds of foliage cards.

    Coordinates run 0-1 across the image, x to the right and y up, the same as
    UVs. Each shape is a dict with a "color", an optional "alpha", an optional
    "to" colour for a vertical gradient from the shape's bottom ("color") to its
    top ("to"), an optional "soft" edge width in image widths for blush and
    glows, and one of:
      "ellipse": (cx, cy, rx, ry), with an optional "angle" in degrees;
      "stroke": [(x, y), ...] with a "width", one number or a list along the
                points, for lash lines, brows, mouths, outlines, blades and stems;
      "polygon": [(x, y), ...], filled.
    Colours are display hex or, in a pack with a project palette, its colour
    names with an optional ".shadow" or ".highlight". Edges are antialiased and
    later shapes paint over earlier ones. background=None starts transparent:
    only the shapes are opaque, and the colour of their edges is carried into
    the transparent texels so filtering leaves no dark or white fringe. To paint
    these shapes straight onto a model, use catkit_paint_surface(obj).decal.
    A shape takes time by the area it covers, so hundreds of small ones are fast.
    There is no shape for text: letters are cleanest as Blender text objects,
    and the guide's blender page has a recipe.
    """
    if not 16 <= size <= 4096:
        raise ValueError("size is the image width in pixels, 16 to 4096.")
    y, x = (np.mgrid[0:size, 0:size] + 0.5) / size
    clear = background is None
    canvas = np.zeros((size, size, 3)) if clear else np.broadcast_to(
        np.array(_linear(_named_color(background, palette))), (size, size, 3)).copy()
    alpha = np.zeros((size, size, 1)) if clear else np.ones((size, size, 1))
    for shape in shapes:
        shape = {**shape, **{key: _named_color(shape[key], palette) for key in ("color", "to") if key in shape}}
        # Only the pixels it can reach: a sign of a hundred letters would else paint a hundred pictures.
        left, right, bottom, top = _paint_box(shape, 1 / size) or (0, 1, 0, 1)
        rows, columns = (slice(*(min(max(int(math.floor(low * size)), 0), size), min(max(int(math.ceil(high * size)), 0), size)))
                         for low, high in ((bottom, top), (left, right)))
        part = rows, columns
        coverage, color = _paint_shape(shape, x[part], y[part], 1 / size)
        # Straight alpha: a shape over the canvas, the canvas colour weighted by what shows.
        under = alpha[part] * (1 - coverage)
        total = coverage + under
        canvas[part] = (color * coverage + canvas[part] * under) / np.maximum(total, 1e-9)
        alpha[part] = total
    if clear:
        if not (alpha > 0.5).any():
            raise ValueError("The shapes cover nothing: with background=None every texel is cut away.")
        canvas = _bleed(canvas, alpha[..., 0] > 0.004)
    return _image(name, np.concatenate([_srgb(canvas), alpha], axis=-1), "sRGB", alpha=clear)


def _shifted(array, dy, dx):
    """An image moved one texel, without wrapping round to its other edge."""
    moved = np.zeros_like(array)
    rows, columns = array.shape[:2]
    moved[max(dy, 0):rows + min(dy, 0), max(dx, 0):columns + min(dx, 0)] = \
        array[max(-dy, 0):rows + min(-dy, 0), max(-dx, 0):columns + min(-dx, 0)]
    return moved


def _bleed(colors, known, steps=16):
    """Carry the colour of painted texels into the transparent ones around them.

    Texture filtering and mipmaps mix a cut-out edge with its neighbours, so a
    transparent texel's colour shows as a fringe; giving it the colour beside it
    hides that. Texels further than `steps` away take the mean painted colour.
    """
    colors, known = colors.copy(), known.copy()
    for _ in range(steps):
        if known.all():
            break
        total = np.zeros_like(colors)
        count = np.zeros(known.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            total += _shifted(colors * known[..., None], dy, dx)
            count += _shifted(known.astype(float), dy, dx)
        grow = ~known & (count > 0)
        colors[grow] = total[grow] / count[grow][:, None]
        known = known | grow
    colors[~known] = colors[known].mean(0) if known.any() else 0
    return colors


def catkit_project_uvs(obj, rect, axis="-Y", layer="CatKitDecal"):
    """Project UVs straight along a world axis so a painted image lands on a known area.

    `axis` names the side the image is seen from: "-Y" is the front, "+Y" the
    back, "+X" and "-X" the sides, "+Z" from above and "-Z" from below. `rect` is
    (left, right, bottom, top) in world metres as seen from that side, so for
    the front left is -X, and it maps to the whole image. Faces outside the rect
    get UVs outside 0-1, and faces turned away from that side (the back of a
    head behind a painted face) get UVs past the image's bottom-left corner: set
    the Image Texture node's `extension` to "EXTEND" so they take the image's
    edge colour (it exports as clamp-to-edge) rather than repeating the artwork,
    and paint a background that suits the rest of the part. Returns the object;
    its UV map is `layer`. catkit_paint_surface(obj).decal paints the same
    shapes onto an existing texture without a UV map of its own.
    """
    sign, letter = (-1 if axis.startswith("-") else 1), axis[-1].upper()
    if letter not in "XYZ":
        raise ValueError('axis is "-Y", "+Y", "-X", "+X", "-Z" or "+Z".')
    left, right, bottom, top = rect
    if right == left or top == bottom:
        raise ValueError("rect needs a width and a height.")
    # Screen axes as seen looking along `axis`: u to the viewer's right, v up.
    u_axis, u_sign, v_axis = {
        ("Y", -1): (0, 1, 2), ("Y", 1): (0, -1, 2),
        ("X", 1): (1, 1, 2), ("X", -1): (1, -1, 2),
        ("Z", 1): (0, 1, 1), ("Z", -1): (0, -1, 1),
    }[(letter, sign)]
    bpy.context.view_layer.update()
    matrix = obj.matrix_world.copy()
    mesh = obj.data
    uv = mesh.uv_layers.get(layer) or mesh.uv_layers.new(name=layer)
    toward = [0.0, 0.0, 0.0]
    toward["XYZ".index(letter)] = sign
    normals = matrix.to_3x3().inverted_safe().transposed()
    for polygon in mesh.polygons:
        # A straight projection also reaches the far side; keep the artwork off it.
        away = (normals @ polygon.normal).dot(toward) <= 0
        for index in polygon.loop_indices:
            point = matrix @ mesh.vertices[mesh.loops[index].vertex_index].co
            u = (point[u_axis] * u_sign - left) / (right - left)
            uv.data[index].uv = (-1, -1) if away else (u, (point[v_axis] - bottom) / (top - bottom))
    return obj
