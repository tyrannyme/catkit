"""Paint a model where it should land on the model, not in its UV layout.

catkit_paint_surface(obj) finds, for every texel of the object's texture, the
point on the model it colours: its world position, normal and part. Paint is
placed by masks over those points - a box, a sphere, a line through world
points, a projection from one side, the colour already there, cavities, sharp
edges, up-facing surfaces, noise - so it crosses UV seams without a break and
never lands on the far side of a part. Base colour, roughness, metallic and
relief (saved as a tangent-space normal map) are painted the same way, on an
imported model's own texture or on a new texture baked from flat or palette
colours. save() writes the maps, pads the island edges, prints what each step
covered and asks the preview for close-ups of the painted places.

Uses blender_surfaces.py's colour, shape and detail-pattern helpers.
"""

import math
import os
import tempfile

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree


# Close-ups the preview renders after the job, filled by CatkitSurface.save().
_PAINT_SPOTS = []
_PAINT_SPOT_LIMIT = 6
# Where a face counts as turned toward a decal's side, as its normal's dot product.
_PAINT_FACING = (0.08, 0.3)
# Painted materials are named "CatKit paint: <model>", so releases, colour slots and
# reviews can tell a painted texture from a palette atlas.
_PAINT_MATERIAL = "CatKit paint"
# The largest texture a job paints: memory runs about 100 bytes per texel.
_PAINT_TEXEL_LIMIT = 4096 * 4096
_PAINT_DIRECTIONS = {
    "-Y": (0, -1, 0), "+Y": (0, 1, 0), "-X": (-1, 0, 0),
    "+X": (1, 0, 0), "-Z": (0, 0, -1), "+Z": (0, 0, 1),
}


def _paint_names(names, limit=4):
    """A few names and how many more, so a model of hundreds of parts keeps its report short."""
    names = list(names)
    if len(names) <= limit + 1:
        return ", ".join(names)
    return f"{', '.join(names[:limit])} and {len(names) - limit} more"


def _paint_hex(linear):
    srgb = _srgb(np.asarray(linear, np.float64))
    return "#" + "".join(f"{int(round(channel * 255)):02x}" for channel in srgb)


def _paint_decode(pixels, is_float):
    """Image pixels to scene-linear: byte images store sRGB-encoded values."""
    pixels = np.asarray(pixels, np.float32)
    if is_float:
        return pixels
    return np.where(pixels <= 0.04045, pixels / 12.92, ((pixels + 0.055) / 1.055) ** 2.4).astype(np.float32)


def _paint_smoothstep(low, high, value):
    t = np.clip((value - low) / ((high - low) or 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


def _paint_fill(values, known):
    """Fill every pixel outside `known` from nearby known pixels (pull-push).

    `values` is (h, w, channels). Used for the gutters between UV islands, so
    filtering and mipmaps at an island's edge keep its colour.
    """
    values = np.where(known[..., None], values, 0).astype(np.float32)
    if known.all() or not known.any():
        return values
    height, width, channels = values.shape
    h, w = height + height % 2, width + width % 2
    total = np.zeros((h, w, channels), np.float32)
    count = np.zeros((h, w), np.float32)
    total[:height, :width] = values
    count[:height, :width] = known
    total = total.reshape(h // 2, 2, w // 2, 2, channels).sum((1, 3))
    count = count.reshape(h // 2, 2, w // 2, 2).sum((1, 3))
    smaller = _paint_fill(total / np.maximum(count, 1)[..., None], count > 0)
    up = smaller.repeat(2, 0).repeat(2, 1)[:height, :width]
    return np.where(known[..., None], values, up)


def _paint_grow(mask, steps):
    """Dilate a boolean image by `steps` pixels (a square neighbourhood)."""
    grown = mask.copy()
    for axis in (0, 1):
        source = grown.copy()
        for shift in range(1, steps + 1):
            if axis == 0:
                grown[shift:] |= source[:-shift]
                grown[:-shift] |= source[shift:]
            else:
                grown[:, shift:] |= source[:, :-shift]
                grown[:, :-shift] |= source[:, shift:]
    return grown


def _paint_box_blur(values, radius):
    """Mean over a (2r+1)^2 window, for an (h, w, c) image."""
    if radius <= 0:
        return values
    out = values.astype(np.float32)
    for axis in (0, 1):
        pad = [(radius + 1, radius) if a == axis else (0, 0) for a in range(out.ndim)]
        counts = np.cumsum(np.pad(out, pad, mode="edge"), axis=axis)
        size = out.shape[axis]
        out = (np.take(counts, np.arange(2 * radius + 1, 2 * radius + 1 + size), axis=axis)
               - np.take(counts, np.arange(0, size), axis=axis)) / (2 * radius + 1)
    return out


def _paint_value_noise(points, seed):
    """Smooth 3D value noise in [-1, 1] at points given in noise cells."""
    base = np.floor(points).astype(np.int64)
    frac = points - base
    fade = frac * frac * (3 - 2 * frac)
    total = 0
    for corner in range(8):
        offset = np.array([(corner >> axis) & 1 for axis in range(3)])
        cell = base + offset
        h = (cell[:, 0] * 73856093) ^ (cell[:, 1] * 19349663) ^ (cell[:, 2] * 83492791) ^ (seed * 2654435761)
        h = (h ^ (h >> 13)) * 1274126177
        value = ((h ^ (h >> 16)) & 0xFFFF) / 32767.5 - 1
        weight = np.prod(np.where(offset, fade, 1 - fade), axis=1)
        total = total + value * weight
    return total


def _paint_node_input(node, name):
    socket = node.inputs.get(name)
    return socket.links[0].from_node if socket is not None and socket.is_linked else None


def _paint_find_image(node, depth=0):
    """The image node feeding `node`, walking back through mixes and colour nodes."""
    if node is None or depth > 6:
        return None
    if node.type == "TEX_IMAGE" and node.image is not None:
        return node
    for socket in node.inputs:
        if socket.is_linked and socket.type in ("RGBA", "VECTOR", "VALUE"):
            found = _paint_find_image(socket.links[0].from_node, depth + 1)
            if found is not None:
                return found
    return None


def _paint_uv_name(node, mesh):
    """The UV map an image node samples, or None when its coordinates tile or aren't UVs."""
    source = _paint_node_input(node, "Vector")
    if source is None:
        render = next((layer for layer in mesh.uv_layers if layer.active_render), None)
        return (render or mesh.uv_layers.active).name if mesh.uv_layers else None
    if source.type == "UVMAP":
        return source.uv_map or ((mesh.uv_layers.active.name) if mesh.uv_layers else None)
    return None


def _paint_uv_source(node, mesh):
    """(uv map, scale, offset) an image node samples, also through a Mapping node such as
    catkit_detail_material's tiling; None when its coordinates aren't UVs."""
    source = _paint_node_input(node, "Vector")
    scale, offset = np.ones(2, np.float32), np.zeros(2, np.float32)
    if source is not None and source.type == "MAPPING":
        if source.vector_type != "POINT" or any(abs(v) > 1e-6 for v in source.inputs["Rotation"].default_value) \
                or any(source.inputs[name].is_linked for name in ("Location", "Rotation", "Scale")):
            return None
        scale = np.array(source.inputs["Scale"].default_value[:2], np.float32)
        offset = np.array(source.inputs["Location"].default_value[:2], np.float32)
        uv_name = _paint_uv_name(source, mesh)
    else:
        uv_name = _paint_uv_name(node, mesh)
    return None if uv_name is None else (uv_name, scale, offset)


def _paint_order_uvs(obj, kept):
    """Make CatKitPaint UV map 0. With `kept` faces on other materials, every other map
    stays (any of them may be read) except the palette's; without, only CatKitPaint does.

    The glTF exporter copies a material whose UV map sits at another index on
    another mesh, so every painted mesh needs CatKitPaint at the same index.
    """
    mesh = obj.data
    render = next((layer.name for layer in mesh.uv_layers if layer.active_render), None)
    names = ["CatKitPaint"] + [layer.name for layer in mesh.uv_layers if kept and layer.name
                               not in ("CatKitPaint", "CatKitPalette", "CatKitPaint previous")]
    if [layer.name for layer in mesh.uv_layers] != names:
        values = {}
        for name in names:
            data = np.empty(len(mesh.loops) * 2, np.float32)
            mesh.uv_layers[name].data.foreach_get("uv", data)
            values[name] = data
        # By name: removing a layer invalidates references to the others.
        for name in [layer.name for layer in mesh.uv_layers]:
            mesh.uv_layers.remove(mesh.uv_layers[name])
        for name in names:
            mesh.uv_layers.new(name=name, do_init=False).data.foreach_set("uv", values[name])
    mesh.uv_layers.active = mesh.uv_layers["CatKitPaint"]
    # Kept materials that read the render map keep reading the same one.
    mesh.uv_layers[render if render in names else "CatKitPaint"].active_render = True


def _paint_palette_material(material):
    """A CatKit palette atlas material, or one catkit_paint_surface made."""
    return material is not None and bool(material.get("catkit_palette_atlas_v1")
                                         or material.name.startswith(_PAINT_MATERIAL))


def _paint_palette_kind(obj):
    """"palette" for a part showing a CatKit palette atlas, "painted" for one painted
    before with catkit_paint_surface, else None."""
    used = {polygon.material_index for polygon in obj.data.polygons}
    materials = [obj.material_slots[i].material for i in used if i < len(obj.material_slots)]
    if any(material is not None and material.get("catkit_palette_atlas_v1") for material in materials):
        return "palette"
    if any(material is not None and material.name.startswith(_PAINT_MATERIAL) for material in materials):
        return "painted"
    return None


def _paint_shader(material):
    if material is None or not material.use_nodes:
        return None
    return next((node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None)


def _paint_channel_image(shader, name):
    """(image node, channel index) feeding Roughness or Metallic through a Separate Color node."""
    source = _paint_node_input(shader, name)
    if source is not None and source.type in ("SEPARATE_COLOR", "SEPRGB"):
        link = shader.inputs[name].links[0]
        image = _paint_node_input(source, "Color") or _paint_node_input(source, "Image")
        if image is not None and image.type == "TEX_IMAGE" and image.image is not None:
            return image, "RGB".index(link.from_socket.name[0]) if link.from_socket.name[0] in "RGB" else 1
    return None


def _paint_image_pixels(image):
    width, height = image.size
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape(height, width, 4)


def _paint_sample(pixels, uv, extend=False):
    """Bilinear samples of an (h, w, c) image at UVs, repeating unless `extend`."""
    height, width = pixels.shape[:2]
    x = uv[:, 0] * width - 0.5
    y = uv[:, 1] * height - 0.5
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]

    def at(xs, ys):
        if extend:
            xs, ys = np.clip(xs, 0, width - 1), np.clip(ys, 0, height - 1)
        else:
            xs, ys = xs % width, ys % height
        return pixels[ys, xs]

    return (at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy)
            + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy)


def _paint_unwrap(objects, size, margin=4, paints=None):
    """Lay the objects' faces out once in a new "CatKitPaint" UV map, at one texel density.

    `paints(material)` picks the faces to lay out; the others keep their own
    materials and get no room in the new texture.

    Each face is projected in metres onto the world plane it faces most;
    connected faces facing the same way form one island, so curved parts get
    a few large islands, as on a cube map. Islands are packed in shelves with
    `margin` texels between them. Seams between islands are where painting
    by place, which crosses them, and the padding on save matter.
    """
    islands = []
    for index, obj in enumerate(objects):
        mesh = obj.data
        matrix = np.array(obj.matrix_world, np.float64)
        co = np.empty(len(mesh.vertices) * 3)
        mesh.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
        normal_matrix = np.array(obj.matrix_world.to_3x3().inverted_safe().transposed())
        normals = np.empty(len(mesh.polygons) * 3)
        mesh.polygons.foreach_get("normal", normals)
        normals = normals.reshape(-1, 3) @ normal_matrix.T
        axis = np.abs(normals).argmax(1)
        key = axis * 2 + (normals[np.arange(len(axis)), axis] < 0)
        # Faces sharing an edge and a facing join one island.
        parent = list(range(len(mesh.polygons)))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        owner = {}
        for polygon in mesh.polygons:
            for edge in polygon.edge_keys:
                other = owner.setdefault(edge, polygon.index)
                if other != polygon.index and key[other] == key[polygon.index]:
                    parent[find(other)] = find(polygon.index)
        painted = [paints is None or bool(paints(slot.material)) for slot in obj.material_slots] or [paints is None]
        groups = {}
        for polygon in mesh.polygons:
            if painted[min(polygon.material_index, len(painted) - 1)]:
                groups.setdefault(find(polygon.index), []).append(polygon.index)
        loop_vertex = np.empty(len(mesh.loops), np.int64)
        mesh.loops.foreach_get("vertex_index", loop_vertex)
        for faces in groups.values():
            first = int(axis[faces[0]])
            u_axis, v_axis = [a for a in range(3) if a != first]
            loops = np.concatenate([np.arange(mesh.polygons[f].loop_start,
                                              mesh.polygons[f].loop_start + mesh.polygons[f].loop_total)
                                    for f in faces])
            flat = co[loop_vertex[loops]][:, [u_axis, v_axis]]
            # Mirror the back-facing side so nothing reads reversed in the texture.
            if key[faces[0]] % 2:
                flat[:, 0] *= -1
            flat -= flat.min(0)
            islands.append([index, loops, flat])
    for island in islands:
        width, height = island[2].max(0)
        if height > width:
            # Turn a tall island a quarter turn (not a mirror), so shelves stay low.
            island[2] = np.stack([island[2][:, 1], width - island[2][:, 0]], 1)
    order = sorted(range(len(islands)), key=lambda i: -islands[i][2].max(0)[1])
    sizes = [islands[i][2].max(0) for i in order]
    area = sum(float(w * h) for w, h in sizes)
    if area <= 0:
        raise ValueError("The objects have no area to paint.")

    def place(side):
        gap = side * margin / size
        x = y = row = 0.0
        spots = []
        for w, h in sizes:
            if x + w + gap > side and x > 0:
                x, y, row = 0.0, y + row + gap, 0.0
            spots.append((x + gap, y + gap))
            x += w + gap
            row = max(row, h)
        return spots, y + row + 2 * gap

    low, high = math.sqrt(area), math.sqrt(area) * 4 + sum(float(max(w, h)) for w, h in sizes)
    for _ in range(40):
        side = (low + high) / 2
        if place(side)[1] <= side and max(float(w) for w, _ in sizes) + 2 * side * margin / size <= side:
            high = side
        else:
            low = side
    spots, _ = place(high)
    layers = [obj.data.uv_layers.get("CatKitPaint") or obj.data.uv_layers.new(name="CatKitPaint")
              for obj in objects]
    values = [np.zeros((len(obj.data.loops), 2), np.float32) for obj in objects]
    for (index, loops, flat), (x, y) in zip([islands[i] for i in order], spots):
        values[index][loops] = (flat + (x, y)) / high
    for layer, value in zip(layers, values):
        layer.data.foreach_set("uv", value.ravel())


class _PaintNoTexels(ValueError):
    pass


class _PaintRepeats(ValueError):
    pass


class CatkitSurface:
    """Texels of one texture mapped to the points of the model they colour.

    Masks are numpy arrays with one value (0-1) per texel; combine them with
    `*` (and), `np.maximum` (or) and `1 - mask` (not). Painting steps take a
    mask and an optional `label`, which names the step in the report and the
    close-ups. Call save() at the end.
    """

    def __init__(self, objects, size=1024, own=None, name=None):
        objects = [objects] if not isinstance(objects, (list, tuple)) else list(objects)
        if not objects or any(obj is None or obj.type != "MESH" for obj in objects):
            raise ValueError("catkit_paint_surface takes a mesh object or a list of mesh objects.")
        if len({obj.name for obj in objects}) != len(objects):
            raise ValueError("Each object may appear once.")
        if not 64 <= size <= 4096:
            raise ValueError("size is a new texture's width in pixels, 64 to 4096.")
        self.name = name or objects[0].name
        self._ops = []
        self._lost = set()
        self._saved = False
        self._cell_cache = {}
        bpy.context.view_layer.update()
        scene = objects[0].users_scene[0]
        meshes = [obj for obj in scene.objects if obj.type == "MESH"]
        palette = [obj for obj in meshes if _paint_palette_kind(obj)]
        self.objects, found, reason = objects, None, None
        # Which faces are painted, by their material; None paints every face.
        self._paints = None
        palette_or_painted = _paint_palette_material
        if own is not False and any(_paint_palette_kind(obj) for obj in objects) \
                and any(_paint_palette_kind(obj) == "palette" for obj in palette):
            # A palette model becomes one painted texture: every palette face (and any
            # painted before) shares it, so the model keeps one material and every
            # part keeps its place on the model's colour gradients. Faces of other
            # materials on those objects, such as a glowing crystal, keep theirs.
            self.objects = palette
            self._paints = palette_or_painted
            reason = "a palette model: all its palette parts now share one painted texture"
        elif not own:
            found = self._shared_texture()
            if found is None:
                reason = "its materials have no single base colour texture laid out over the model"
        if found is not None:
            image, uv_name = found
            # Everything showing this texture is painted together, so padding and new
            # maps never treat another object's texels as empty; only the faces
            # showing it are painted.
            self.objects = objects + [obj for obj in meshes if obj not in objects
                                      and any(self._shows_texture(slot.material, image) for slot in obj.material_slots)]
            self._paints = lambda material: self._shows_texture(material, image)
            if image.size[0] * image.size[1] > _PAINT_TEXEL_LIMIT:
                raise ValueError(f"{image.name} is {image.size[0]}x{image.size[1]}; surface painting handles up to "
                                 "4096x4096 (16M texels) within a job's memory and time. Scale the image down first.")
            try:
                self._rasterize(uv_name, image.size[0], image.size[1])
            except _PaintRepeats as repeating:
                reason = f"{image.name} repeats on {repeating} (its UVs span a whole tile)"
                if own is False:
                    raise ValueError(f"Can't paint {image.name} in place: it {reason[len(image.name) + 1:]}. "
                                     "Paint with own=None to give the model its own texture.") from None
                size, found = max(size, min(4096, max(image.size))), None
            except _PaintNoTexels:
                if self._uv_area * image.size[0] * image.size[1] > 1:
                    raise ValueError(f"The UVs of {uv_name!r} cover no texel centre of {image.name}, though they "
                                     "aren't collapsed: check that the faces really use this map and image.")
                # UVs on points and lines of the image: a palette atlas, as a GLB import
                # shows one. Everything showing it shares the new texture, as above.
                if own is False:
                    raise ValueError(f"Can't paint {image.name} in place: it is a palette atlas, whose faces sit on "
                                     "points and lines of it. Paint with own=None to give the model its own texture.")
                reason, found = (f"a palette model: everything showing {image.name} now shares one painted "
                                 "texture"), None
                self._paints = lambda material: self._shows_texture(material, image) or palette_or_painted(material)
            else:
                if self._overlap >= 0.005:
                    # Mirrored halves or overlapping islands: one texel would paint two places.
                    reason = (f"{self._overlap:.1%} of {image.name}'s texels are shared by two places on the "
                              f"model (mirrored or overlapping UVs), around {self._shared_where}")
                    if own is False:
                        raise ValueError(f"Can't paint {image.name} in place: {reason}. Paint with own=None to give "
                                         "the model its own texture.")
                    size = max(size, min(4096, max(image.size)))
                    found = None
        if found is None:
            self._make_own(size)
            self.own = True
            self.reason = reason or "own=True"
        else:
            self.own = False
            self.reason = None
            self.image = image
            self.uv_name = uv_name
            pixels = _paint_image_pixels(image)
            self.color = _paint_decode(pixels.reshape(-1, 4)[self._pix, :3], image.is_float)
            del pixels
            self.rough, self.metal = self._channels_from_materials()
        self._changed = np.zeros(self.count, bool)
        self._relief = None
        self._touched_channels = set()

    # Building the texel map ---------------------------------------------------------

    def _materials(self):
        return [slot.material for obj in self.objects for slot in obj.material_slots]

    def _shared_texture(self):
        """(image, uv map) when the textured materials' base colour is one image laid out by
        UVs. Materials with no image, such as a plain glowing crystal, are left out: their
        faces aren't painted and keep their material."""
        images, uv_names = set(), set()
        for obj in self.objects:
            used = {polygon.material_index for polygon in obj.data.polygons}
            for index in used:
                material = obj.material_slots[index].material if index < len(obj.material_slots) else None
                shader = _paint_shader(material)
                node = _paint_find_image(_paint_node_input(shader, "Base Color")) if shader else None
                if node is None:
                    continue
                uv_name = _paint_uv_name(node, obj.data)
                if uv_name is None:
                    return None
                images.add(node.image)
                uv_names.add(uv_name)
        if len(images) != 1 or len(uv_names) != 1:
            return None
        return images.pop(), uv_names.pop()

    def _triangles(self, uv_name):
        """World-space corners, corner normals and UVs of every evaluated triangle."""
        depsgraph = bpy.context.evaluated_depsgraph_get()
        parts = {"pos": [], "nrm": [], "uv": [], "obj": [], "mat": [], "vert": [], "groups": []}
        self._material_names = []
        self._kept = []  # per object, which of its evaluated triangles are painted
        vertex_offset = 0
        for index, obj in enumerate(self.objects):
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh(preserve_all_data_layers=True, depsgraph=depsgraph)
            try:
                mesh.calc_loop_triangles()
                layer = mesh.uv_layers.get(uv_name)
                if layer is None:
                    raise ValueError(f"{obj.name} has no UV map {uv_name!r}.")
                count = len(mesh.loop_triangles)
                loops = np.empty(count * 3, np.int32)
                verts = np.empty(count * 3, np.int32)
                polys = np.empty(count, np.int32)
                mesh.loop_triangles.foreach_get("loops", loops)
                mesh.loop_triangles.foreach_get("vertices", verts)
                mesh.loop_triangles.foreach_get("polygon_index", polys)
                materials = np.zeros(len(mesh.polygons), np.int32)
                mesh.polygons.foreach_get("material_index", materials)
                co = np.empty(len(mesh.vertices) * 3, np.float32)
                mesh.vertices.foreach_get("co", co)
                matrix = np.array(evaluated.matrix_world, np.float32)
                co = co.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
                normals = np.empty(len(mesh.loops) * 3, np.float32)
                mesh.corner_normals.foreach_get("vector", normals)
                rotation = np.array(evaluated.matrix_world.to_3x3().inverted_safe().transposed(), np.float32)
                normals = normals.reshape(-1, 3) @ rotation.T
                normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
                uv = np.empty(len(mesh.loops) * 2, np.float32)
                layer.data.foreach_get("uv", uv)
                slot_names = [slot.material.name if slot.material else "" for slot in obj.material_slots] or [""]
                offset = len(self._material_names)
                self._material_names.extend(slot_names)
                slot_of = np.clip(materials[polys], 0, len(slot_names) - 1)
                if self._paints is None:
                    kept = np.arange(count)
                else:
                    painted = [bool(self._paints(slot.material)) for slot in obj.material_slots] or [False]
                    kept = np.flatnonzero(np.array(painted)[slot_of])
                self._kept.append(kept)
                loops, verts = loops.reshape(-1, 3)[kept].ravel(), verts.reshape(-1, 3)[kept].ravel()
                polys, slot_of, count = polys[kept], slot_of[kept], len(kept)
                weights = {}
                for group in obj.vertex_groups:
                    weights[group.name] = np.zeros(len(mesh.vertices), np.float32)
                names = {group.index: group.name for group in obj.vertex_groups}
                if names:
                    for vertex in mesh.vertices:
                        for element in vertex.groups:
                            name = names.get(element.group)
                            if name is not None:
                                weights[name][vertex.index] = element.weight
                parts["pos"].append(co[verts].reshape(-1, 3, 3))
                parts["nrm"].append(normals[loops].reshape(-1, 3, 3))
                parts["uv"].append(uv.reshape(-1, 2)[loops].reshape(-1, 3, 2))
                parts["obj"].append(np.full(count, index, np.int32))
                parts["mat"].append(offset + slot_of)
                parts["vert"].append(verts.reshape(-1, 3) + vertex_offset)
                parts["groups"].append((vertex_offset, len(mesh.vertices), weights))
                vertex_offset += len(mesh.vertices)
            finally:
                evaluated.to_mesh_clear()
        self._tri_pos = np.concatenate(parts["pos"])
        self._tri_nrm = np.concatenate(parts["nrm"])
        self._tri_uv = np.concatenate(parts["uv"])
        self._tri_obj = np.concatenate(parts["obj"])
        self._tri_mat = np.concatenate(parts["mat"])
        self._tri_vert = np.concatenate(parts["vert"])
        self._groups = parts["groups"]
        self._vertex_count = vertex_offset
        if not len(self._tri_pos):
            raise ValueError("The objects have no faces to paint.")

    def _rasterize(self, uv_name, width, height):
        """Every texel whose centre lies in a triangle, with the point it colours.

        Each texel keeps the first triangle that covers it, in a per-pixel owner
        image, so memory stays proportional to the texture. A texel a second,
        distant triangle also covers is shared: mirrored or overlapping UVs.
        """
        self._triangles(uv_name)
        spans = self._tri_uv.max(1) - self._tri_uv.min(1)
        # Exactly one tile is an ordinary full unwrap, such as a default plane's 0-1 UVs.
        repeats = np.flatnonzero((spans > 1 + 1e-4).any(1))
        if len(repeats):
            # A triangle spanning a whole tile shows the texture more than once: no
            # texel can stand for one place on it, and drawing every tile is slow.
            raise _PaintRepeats(self.objects[int(self._tri_obj[repeats[0]])].name)
        self._cols, self._rows = width, height
        # A whole-number shift samples the same texture (repeat), so each triangle is
        # moved back to the 0-1 tile its centre lies in.
        uv = self._tri_uv - np.floor(self._tri_uv.mean(1, keepdims=True))
        self._tri_uv = uv.astype(np.float32)
        e1, e2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
        self._uv_area = float(np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]).sum() / 2)
        corners = self._tri_uv * np.array([width, height], np.float32)
        owner = np.full(width * height, -1, np.int32)
        weights = np.zeros((width * height, 2), np.float32)
        shared = np.zeros(width * height, bool)
        reach = [np.full(3, np.inf), np.full(3, -np.inf)]  # where the second places are
        low = np.floor(corners.min(1)).astype(np.int64)
        high = np.ceil(corners.max(1)).astype(np.int64)
        span = float(np.linalg.norm(self._tri_pos.reshape(-1, 3).max(0) - self._tri_pos.reshape(-1, 3).min(0))) or 1
        # A triangle crossing a tile edge is drawn once per tile it overlaps, shifted
        # into 0-1 each time: a whole-number shift samples the same texture.
        pieces = [(index, tx, ty) for index in range(len(corners))
                  for tx in range(int(np.floor(low[index][0] / width)), int(np.floor((high[index][0] - 1e-6) / width)) + 1)
                  for ty in range(int(np.floor(low[index][1] / height)), int(np.floor((high[index][1] - 1e-6) / height)) + 1)]
        for index, tx, ty in pieces:
            shift = np.array([tx * width, ty * height], np.float32)
            (x0, y0) = np.maximum(low[index] - shift.astype(np.int64), 0)
            (x1, y1) = np.minimum(high[index] - shift.astype(np.int64), (width - 1, height - 1))
            if x1 < x0 or y1 < y0:
                continue
            a, b, c = corners[index] - shift
            d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if abs(d) < 1e-12:
                continue
            ys, xs = np.mgrid[y0:y1 + 1, x0:x1 + 1]
            px, py = xs.ravel() + 0.5, ys.ravel() + 0.5
            l0 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / d
            l1 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / d
            inside = (l0 >= -1e-4) & (l1 >= -1e-4) & (1 - l0 - l1 >= -1e-4)
            if not inside.any():
                continue
            pix = (ys.ravel() * width + xs.ravel())[inside]
            l0, l1 = l0[inside], l1[inside]
            current = owner[pix]
            free = current < 0
            owner[pix[free]] = index
            weights[pix[free]] = np.stack([l0[free], l1[free]], 1)
            taken = ~free & (current != index)
            if taken.any():
                # The same point reached from a neighbouring triangle is not sharing.
                here = np.stack([l0[taken], l1[taken], 1 - l0[taken] - l1[taken]], 1) @ self._tri_pos[index]
                other = current[taken]
                w = weights[pix[taken]]
                there = np.einsum("nk,nkd->nd", np.concatenate([w, 1 - w.sum(1, keepdims=True)], 1),
                                  self._tri_pos[other])
                far = np.linalg.norm(here - there, axis=1) > span * 0.01
                if far.any():
                    shared[pix[taken][far]] = True
                    reach = [np.minimum(reach[0], here[far].min(0)), np.maximum(reach[1], here[far].max(0))]
        self._pix = np.flatnonzero(owner >= 0).astype(np.int32)
        if not len(self._pix):
            raise _PaintNoTexels(f"No texel centre falls inside any triangle of UV map {uv_name!r}: "
                                 "the UVs are missing, collapsed or outside 0-1.")
        self.count = len(self._pix)
        self._tri = owner[self._pix]
        w = weights[self._pix]
        self._bary = np.concatenate([w, 1 - w.sum(1, keepdims=True)], 1)
        del owner, weights
        self._overlap = float(shared[self._pix].sum()) / self.count
        self.pos = np.empty((self.count, 3), np.float32)
        self.nrm = np.empty((self.count, 3), np.float32)
        step = 1 << 20
        for start in range(0, self.count, step):
            part = slice(start, start + step)
            self.pos[part] = np.einsum("nk,nkd->nd", self._bary[part], self._tri_pos[self._tri[part]])
            normal = np.einsum("nk,nkd->nd", self._bary[part], self._tri_nrm[self._tri[part]])
            self.nrm[part] = normal / np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
        self._shared_where = ""
        if self._overlap:
            # Both places: where the texels are kept and where they are reused.
            at = self.pos[shared[self._pix]]
            lowest, highest = np.minimum(at.min(0), reach[0]), np.maximum(at.max(0), reach[1])
            names = sorted({self.objects[i].name for i in np.unique(self._tri_obj[self._tri[shared[self._pix]]])})
            self._shared_where = (f"{', '.join(names)} from {np.round(lowest, 2).tolist()} to "
                                  f"{np.round(highest, 2).tolist()}")
        # Metres per texel along U and V, per triangle: the UV-to-world Jacobian.
        e1 = self._tri_pos[:, 1] - self._tri_pos[:, 0]
        e2 = self._tri_pos[:, 2] - self._tri_pos[:, 0]
        q1 = corners[:, 1] - corners[:, 0]
        q2 = corners[:, 2] - corners[:, 0]
        det = q1[:, 0] * q2[:, 1] - q1[:, 1] * q2[:, 0]
        det = np.where(np.abs(det) < 1e-12, 1e-12, det)
        along_u = (e1 * q2[:, 1:2] - e2 * q1[:, 1:2]) / det[:, None]
        along_v = (e2 * q1[:, 0:1] - e1 * q2[:, 0:1]) / det[:, None]
        self._tri_texel = np.stack([np.linalg.norm(along_u, axis=1), np.linalg.norm(along_v, axis=1)], 1)
        self._texel = float(np.median(self._tri_texel[self._tri].mean(1)))

    def _make_own(self, size):
        """Give the objects one new texture, laid out once, baked from their current colours."""
        resolve = globals().get("catkit_resolve_palette_gradients")
        if resolve is not None:
            # Palette world gradients are otherwise set only after the asset code.
            resolve(self.objects[0].users_scene[0])
        for obj in self.objects:
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            # A part painted before keeps its old layout under another name to bake from.
            old = obj.data.uv_layers.get("CatKitPaint")
            if old is not None:
                old.name = "CatKitPaint previous"
                for slot in obj.material_slots:
                    if slot.material and slot.material.node_tree:
                        for node in slot.material.node_tree.nodes:
                            if node.type in ("UVMAP", "NORMAL_MAP") and node.uv_map == "CatKitPaint":
                                node.uv_map = "CatKitPaint previous"
        sources = self._material_sources()
        _paint_unwrap(self.objects, size, paints=self._paints)
        self._rasterize("CatKitPaint", size, size)
        if self._overlap >= 0.005:
            # Mirror, Array and Solidify copy the new UVs onto the geometry they add.
            copying = sorted({f"{obj.name} ({modifier.type.title()})" for obj in self.objects
                              for modifier in obj.modifiers if modifier.show_viewport})
            raise ValueError(f"{self._overlap:.0%} of the new texture is shared by several places on the model"
                             + (f", copied by modifiers on {', '.join(copying)}" if copying else "")
                             + ". Apply them with catkit_apply_modifiers(obj) before painting.")
        self.uv_name = "CatKitPaint"
        # Each texel takes the colour, roughness and metallic its material gave it.
        color = np.full((self.count, 3), 0.8, np.float32)
        rough = np.full(self.count, 0.5, np.float32)
        metal = np.zeros(self.count, np.float32)
        material_of = self._tri_mat[self._tri]
        for index, name in enumerate(self._material_names):
            texels = np.flatnonzero(material_of == index)
            if not len(texels):
                continue
            source = sources.get(name)
            if source is None:
                continue
            for channel, target in (("color", color), ("rough", rough), ("metal", metal)):
                value = source[channel]
                if isinstance(value, tuple):
                    pixels, uv_name, scale, offset, extend, component = value
                    uv = self._source_uv(texels, uv_name) * scale + offset
                    sampled = _paint_sample(pixels, uv, extend)
                    target[texels] = sampled[:, :3] if component is None else sampled[:, component]
                else:
                    target[texels] = value
        self.color, self.rough, self.metal = color, rough, metal
        self.image = bpy.data.images.new(f"{self.name} paint", size, size, alpha=False)
        self.image.colorspace_settings.name = "sRGB"

    def _material_sources(self, colors=True):
        """Per material: base colour, roughness and metallic as constants or (pixels, uv, extend, channel)."""
        sources = {}
        for obj in self.objects:
            for slot in obj.material_slots:
                material = slot.material
                if material is None or material.name in sources:
                    continue
                shader = _paint_shader(material)
                if shader is None:
                    sources[material.name] = {"color": tuple(material.diffuse_color[:3]),
                                              "rough": material.roughness, "metal": material.metallic}
                    continue
                entry = {}
                node = _paint_find_image(_paint_node_input(shader, "Base Color"))
                coordinates = _paint_uv_source(node, obj.data) if node is not None else None
                if not colors:
                    entry["color"] = None
                elif node is not None:
                    pixels = _paint_image_pixels(node.image)
                    pixels = np.concatenate([_paint_decode(pixels[..., :3], node.image.is_float),
                                             pixels[..., 3:]], -1)
                    # Coordinates we can't follow still give the image's average colour, not grey.
                    entry["color"] = ((pixels, *coordinates, node.extension == "EXTEND", None) if coordinates
                                      else pixels[..., :3].reshape(-1, 3).mean(0))
                else:
                    entry["color"] = np.array(shader.inputs["Base Color"].default_value[:3], np.float32)
                for channel, socket in (("rough", "Roughness"), ("metal", "Metallic")):
                    linked = _paint_channel_image(shader, socket)
                    coordinates = _paint_uv_source(linked[0], obj.data) if linked else None
                    if linked and coordinates:
                        entry[channel] = (_paint_image_pixels(linked[0].image), *coordinates,
                                          linked[0].extension == "EXTEND", linked[1])
                    else:
                        entry[channel] = float(shader.inputs[socket].default_value)
                # A new texture replaces the painted materials with one opaque material
                # without emission; other materials keep their faces.
                if self._paints is not None and not self._paints(material):
                    sources[material.name] = entry
                    continue
                alpha = shader.inputs.get("Alpha")
                if alpha is not None and (alpha.is_linked or alpha.default_value < 1):
                    self._lost.add(f"{material.name}'s transparency")
                strength, glow = shader.inputs.get("Emission Strength"), shader.inputs.get("Emission Color")
                if strength is not None and glow is not None and (strength.is_linked or strength.default_value > 0) \
                        and (glow.is_linked or max(glow.default_value[:3]) > 0):
                    self._lost.add(f"{material.name}'s emission")
                sources[material.name] = entry
        return sources

    def _source_uv(self, texels, uv_name):
        """The UVs of another map at these texels' points."""
        cache = getattr(self, "_uv_cache", {})
        self._uv_cache = cache
        if uv_name not in cache:
            depsgraph = bpy.context.evaluated_depsgraph_get()
            layers = []
            for obj in self.objects:
                evaluated = obj.evaluated_get(depsgraph)
                mesh = evaluated.to_mesh(preserve_all_data_layers=True, depsgraph=depsgraph)
                try:
                    mesh.calc_loop_triangles()
                    loops = np.empty(len(mesh.loop_triangles) * 3, np.int32)
                    mesh.loop_triangles.foreach_get("loops", loops)
                    layer = mesh.uv_layers.get(uv_name)
                    uv = np.zeros(len(mesh.loops) * 2, np.float32)
                    if layer is not None:
                        layer.data.foreach_get("uv", uv)
                    layers.append(uv.reshape(-1, 2)[loops].reshape(-1, 3, 2)[self._kept[len(layers)]])
                finally:
                    evaluated.to_mesh_clear()
            cache[uv_name] = np.concatenate(layers)
        return np.einsum("nk,nkd->nd", self._bary[texels], cache[uv_name][self._tri[texels]])

    def _channels_from_materials(self):
        """Per-texel roughness and metallic from the shared texture's materials."""
        sources = self._material_sources(colors=False)
        rough = np.full(self.count, 0.5, np.float32)
        metal = np.zeros(self.count, np.float32)
        material_of = self._tri_mat[self._tri]
        for index, name in enumerate(self._material_names):
            texels = np.flatnonzero(material_of == index)
            source = sources.get(name)
            if not len(texels) or source is None:
                continue
            for channel, target in (("rough", rough), ("metal", metal)):
                value = source[channel]
                if isinstance(value, tuple):
                    pixels, uv_name, scale, offset, extend, component = value
                    uv = self._source_uv(texels, uv_name) * scale + offset
                    target[texels] = _paint_sample(pixels, uv, extend)[:, component]
                else:
                    target[texels] = value
        return rough, metal

    # Masks ---------------------------------------------------------------------------

    def _mask(self, mask):
        if mask is None:
            return np.ones(self.count, np.float32)
        mask = np.asarray(mask, np.float32)
        if mask.ndim == 0:
            return np.full(self.count, float(mask), np.float32)
        if mask.shape != (self.count,):
            raise ValueError(f"A mask needs one value per texel ({self.count}); got shape {mask.shape}. "
                             "Build masks with this surface's methods.")
        return np.clip(mask, 0, 1)

    @property
    def bounds(self):
        """The painted objects' world box, (low, high)."""
        return self.pos.min(0).tolist(), self.pos.max(0).tolist()

    def extent(self, mask):
        """The world box, (low, high), of the texels a mask covers, such as one part's."""
        inside = self._mask(mask) > 0.5
        if not inside.any():
            raise ValueError("extent's mask covers no texel.")
        return self.pos[inside].min(0).tolist(), self.pos[inside].max(0).tolist()

    def part(self, *names):
        """1 on the named objects, materials or vertex groups (parts from catkit_join, bones of a rig)."""
        mask = np.zeros(self.count, np.float32)
        object_names = {obj.name: i for i, obj in enumerate(self.objects)}
        weights = np.zeros(self._vertex_count, np.float32)
        grouped = False
        # One pass over the texels for every named object: a palette model can name hundreds.
        chosen = [object_names[name] for name in names if name in object_names]
        if chosen:
            mask = np.maximum(mask, np.isin(self._tri_obj[self._tri], chosen))
        for name in names:
            if name in object_names:
                continue
            if name in self._material_names:
                ids = [i for i, n in enumerate(self._material_names) if n == name]
                mask = np.maximum(mask, np.isin(self._tri_mat[self._tri], ids))
                continue
            found = False
            for offset, count, groups in self._groups:
                if name in groups:
                    weights[offset:offset + count] += groups[name]
                    found = grouped = True
            if not found:
                groups = sorted({group for _, _, entry in self._groups for group in entry})
                raise ValueError(f"No object, material or vertex group named {name!r}. Objects: "
                                 f"{_paint_names(sorted(object_names), 40)}; "
                                 f"materials: {sorted(set(self._material_names) - {''})}; groups: "
                                 f"{groups[:40]}{' …' if len(groups) > 40 else ''}.")
        if grouped:
            # Smooth across each triangle from its corners' weights.
            corner = np.minimum(weights, 1)[self._tri_vert[self._tri]]
            mask = np.maximum(mask, np.einsum("nk,nk->n", self._bary, corner))
        return mask.astype(np.float32)

    def color_like(self, color, within=0.12, smooth=2):
        """1 where the texture's current colour is near `color` (display hex), fading to 0 at `within`.

        Distance is in display (sRGB) units, 0-1 per channel. The texture is
        averaged over `smooth` texels first, so a noisy painted texture gives a
        clean region instead of speckles.
        """
        target = _srgb(np.array(_linear(color))).astype(np.float32)
        distance = np.linalg.norm(_srgb(self.color) - target, axis=1).astype(np.float32)
        if smooth > 0:
            # Average the distance over nearby texels of the same islands, so
            # single noisy texels neither join nor leave the region.
            grid = np.zeros((self._rows, self._cols, 2), np.float32)
            grid.reshape(-1, 2)[self._pix] = np.stack([distance, np.ones_like(distance)], 1)
            grid = _paint_box_blur(grid, int(smooth)).reshape(-1, 2)[self._pix]
            distance = grid[:, 0] / np.maximum(grid[:, 1], 1e-6)
        mask = 1 - _paint_smoothstep(within * 0.5, within, distance)
        if mask.max() < 0.5:
            raise ValueError(f"No texel is within {within} of {color}. The texture's main colours: "
                             + ", ".join(f"{hex_} ({share:.0%})" for hex_, share in self.colors()) + ".")
        return mask.astype(np.float32)

    def painted(self, label):
        """The mask an earlier labelled step painted, to give it gloss or relief too."""
        steps = [op for op in self._ops if op["label"] == label]
        if not steps:
            raise ValueError(f"No step labelled {label!r}; labels so far: {[op['label'] for op in self._ops]}.")
        mask = np.zeros(self.count, np.float32)
        for op in steps:
            mask[op["texels"]] = np.maximum(mask[op["texels"]], op["weights"])
        return mask

    def colors(self, count=8, mask=None):
        """The texture's main colours as (display hex, share of the masked surface), largest first."""
        weights = self._mask(mask)
        srgb = _srgb(self.color)
        bins = np.clip((srgb * 8).astype(np.int32), 0, 7)
        keys = bins[:, 0] * 64 + bins[:, 1] * 8 + bins[:, 2]
        totals = np.bincount(keys, weights, 512)
        found = []
        for key in np.argsort(totals)[::-1][:count]:
            if totals[key] <= 0:
                break
            members = keys == key
            mean = (self.color[members] * weights[members, None]).sum(0) / weights[members].sum()
            found.append((_paint_hex(mean), float(totals[key] / max(weights.sum(), 1e-9))))
        return found

    def box(self, low, high, soft=0.0):
        """1 inside the world-space box from `low` to `high` (x, y, z), fading over `soft` metres."""
        low, high = np.array(low, np.float32), np.array(high, np.float32)
        if np.any(high <= low):
            raise ValueError("box needs low < high on every axis.")
        soft = max(float(soft), self._texel)
        inside = np.minimum(self.pos - low, high - self.pos).min(1)
        return np.clip(0.5 + inside / soft, 0, 1).astype(np.float32)

    def sphere(self, center, radius, soft=0.0):
        """1 within `radius` metres of `center`, fading over `soft` metres."""
        soft = max(float(soft), self._texel)
        distance = np.linalg.norm(self.pos - np.array(center, np.float32), axis=1)
        return np.clip(0.5 + (radius - distance) / soft, 0, 1).astype(np.float32)

    def line(self, points, width, soft=0.0):
        """1 within width/2 of a polyline through world points: stripes, seams, scratches, strands.

        `width` is metres, one number or one per point for a taper. The line is
        measured in 3D, so it continues across UV seams.
        """
        points = np.array(points, np.float32)
        if points.ndim != 2 or points.shape[1] != 3 or len(points) < 2:
            raise ValueError("line needs two or more (x, y, z) points.")
        widths = np.broadcast_to(np.array(width, np.float32), (len(points),)) if np.ndim(width) == 0 \
            else np.array(width, np.float32)
        if len(widths) != len(points):
            raise ValueError("line needs one width per point, or one width.")
        soft = max(float(soft), self._texel)
        best = np.full(self.count, np.inf, np.float32)
        for index in range(len(points) - 1):
            start, end = points[index], points[index + 1]
            along = end - start
            t = np.clip(((self.pos - start) @ along) / max(float(along @ along), 1e-12), 0, 1)
            distance = np.linalg.norm(self.pos - (start + t[:, None] * along), axis=1)
            best = np.minimum(best, distance - (widths[index] * (1 - t) + widths[index + 1] * t) / 2)
        return np.clip(0.5 - best / soft, 0, 1).astype(np.float32)

    def facing(self, direction, start=0.2, full=0.7):
        """How much each texel's surface faces `direction` (x, y, z): 0 below `start`, 1 above `full`."""
        direction = np.array(direction, np.float32)
        direction /= max(float(np.linalg.norm(direction)), 1e-12)
        return _paint_smoothstep(start, full, self.nrm @ direction).astype(np.float32)

    def height(self, full, none):
        """A ramp along world Z: 1 at z=`full`, 0 at z=`none`. Grime toward the floor: height(0, 0.3)."""
        if full == none:
            raise ValueError("height needs different full and none heights.")
        t = np.clip((self.pos[:, 2] - none) / (full - none), 0, 1)
        return (t * t * (3 - 2 * t)).astype(np.float32)

    def noise(self, scale, seed=0, octaves=3):
        """Smooth world-space noise in 0-1 with features about `scale` metres across, continuous over seams."""
        if scale <= 0:
            raise ValueError("noise scale is metres, above 0.")
        def compute(positions, normals):
            total, weight, amplitude = 0, 0, 1.0
            for octave in range(octaves):
                frequency = 2 ** octave / scale
                points = positions.astype(np.float64) * frequency
                total = total + amplitude * _paint_value_noise(points, seed + octave)
                weight += amplitude
                amplitude *= 0.5
            return np.clip(0.5 + 0.75 * total / weight, 0, 1).astype(np.float32)

        # The finest octave still spans several samples when spread from a sparser grid.
        return self._sampled(compute)

    def _cells(self, size):
        """Small world-space cells over the surface, split by facing so the two sides of
        a thin part stay apart: (cell index of each texel, cell count, each cell's
        index of its 27 neighbours or -1). Cached, since masks often share a size."""
        if size in self._cell_cache:
            return self._cell_cache[size]
        facing = np.abs(self.nrm).argmax(1)
        side = (facing * 2 + (self.nrm[np.arange(self.count), facing] < 0)).astype(np.int64)
        lowest = self.pos.min(0)
        key = np.zeros(self.count, np.int64)
        span = []
        for axis in range(3):
            cell = np.floor((self.pos[:, axis] - lowest[axis]) / size).astype(np.int64) + 1
            span.append(int(cell.max()) + 2)
            key = key * span[-1] + cell
        key = key * 6 + side
        keys, inverse = np.unique(key, return_inverse=True)
        del key
        strides = np.array([span[1] * span[2] * 6, span[2] * 6, 6], np.int64)
        table = np.full((len(keys), 27), -1, np.int32)
        for j in range(27):
            offset = (np.array([j // 9, j // 3 % 3, j % 3]) - 1) @ strides
            found = np.minimum(np.searchsorted(keys, keys + offset), len(keys) - 1)
            table[:, j] = np.where(keys[found] == keys + offset, found, -1)
        # Each texel blends the 8 cells around its point: its own and the neighbours on
        # the side of the cell it lies in. Its first corner's place in the neighbour
        # table and its fractions are kept, so each mask after the first is cheaper.
        offset = (self.pos - lowest) / np.float32(size)
        offset -= np.floor(offset) + np.float32(0.5)
        low = offset < 0
        fraction = (offset + low).astype(np.float32)
        first = inverse.astype(np.int32) * 27 + ((1 - low[:, 0]) * 9 + (1 - low[:, 1]) * 3
                                                 + (1 - low[:, 2])).astype(np.int32)
        cells = (inverse.astype(np.int32), len(keys), table, first, fraction)
        self._cell_cache = {size: cells}
        return cells

    def _sampled(self, compute, limit=200000):
        """Evaluate an expensive function of (points, normals) once per small world-space
        cell of the surface, about `limit` cells, and blend it over the texels
        trilinearly. Working in 3D keeps values right across UV seams and between
        islands. Every mask uses the same cells, so they are built once."""
        size = max(self._texel * math.sqrt(self.count / limit), self._texel)
        inverse, count, table, first, fraction = self._cells(size)
        if count * 2 > self.count:
            return compute(self.pos, self.nrm).astype(np.float32)
        members = np.bincount(inverse, minlength=count)[:, None]
        points = np.stack([np.bincount(inverse, self.pos[:, axis], count) for axis in range(3)], 1) / members
        normals = np.stack([np.bincount(inverse, self.nrm[:, axis], count) for axis in range(3)], 1)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        values = compute(points.astype(np.float32), normals.astype(np.float32)).astype(np.float32)
        flat = table.reshape(-1)
        total = np.zeros(self.count, np.float32)
        weight = np.zeros(self.count, np.float32)
        for corner_xy in range(4):
            sx, sy = corner_xy >> 1, corner_xy & 1
            wxy = (fraction[:, 0] if sx else 1 - fraction[:, 0]) * (fraction[:, 1] if sy else 1 - fraction[:, 1])
            for sz in (0, 1):
                neighbour = flat[first + (sx * 9 + sy * 3 + sz)]
                w = wxy * (fraction[:, 2] if sz else 1 - fraction[:, 2])
                w[neighbour < 0] = 0
                total += w * values[neighbour]
                weight += w
        own = values[inverse]
        return np.where(weight > 1e-6, total / np.maximum(weight, 1e-6), own).astype(np.float32)

    def _bvh(self):
        if getattr(self, "_tree", None) is None:
            corners = self._tri_pos.reshape(-1, 3)
            self._tree = BVHTree.FromPolygons([tuple(point) for point in corners],
                                              [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(self._tri_pos))],
                                              epsilon=0.0)
        return self._tree

    def cavity(self, reach, rays=8):
        """Ambient occlusion: 0 in the open, toward 1 where the model encloses the surface within `reach` metres.

        Dirt, soot and moss gather where this is high. Measured with rays on
        the painted objects only.
        """
        tree = self._bvh()
        golden = math.pi * (3 - math.sqrt(5))
        # Cosine-weighted directions around +Z, turned onto each normal.
        radius = np.sqrt((np.arange(rays) + 0.5) / rays)
        angle = golden * np.arange(rays)
        local = np.stack([np.cos(angle) * radius, np.sin(angle) * radius, np.sqrt(1 - radius ** 2)], 1)
        offset = max(self._texel * 0.5, reach * 1e-3)

        def compute(positions, normals):
            n = normals.astype(np.float64)
            helper = np.where(np.abs(n[:, :1]) < 0.9, [[1.0, 0, 0]], [[0, 1.0, 0]])
            tangent = np.cross(n, helper)
            tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
            bitangent = np.cross(n, tangent)
            directions = (local[None, :, 0:1] * tangent[:, None] + local[None, :, 1:2] * bitangent[:, None]
                          + local[None, :, 2:3] * n[:, None]).reshape(-1, 3).tolist()
            origins = np.repeat(positions + n * offset, rays, axis=0).tolist()
            cast = tree.ray_cast

            def blocked(origin, direction):
                # A back face is the part's own surface seen from inside, where a
                # cell's averaged point sits under a rounded edge: not shelter.
                hit = cast(origin, direction, reach)
                return hit[0] is not None and (hit[1][0] * direction[0] + hit[1][1] * direction[1]
                                               + hit[1][2] * direction[2]) < 0

            hits = np.fromiter((blocked(o, d) for o, d in zip(origins, directions)), bool, len(origins))
            return hits.reshape(-1, rays).mean(1)

        return self._sampled(compute)

    def edges(self, width, angle=30):
        """1 along convex edges sharper than `angle` degrees, fading over `width` metres: chipped paint, worn corners."""
        corners = self._tri_pos
        normal = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
        normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
        # Triangles meet along edges keyed by rounded world positions, which also
        # joins UV seams and separate meshes that touch.
        keys = np.round(corners / max(self._texel * 0.25, 1e-6)).astype(np.int64)
        edges = {}
        for t in range(len(corners)):
            for a, b in ((0, 1), (1, 2), (2, 0)):
                ka, kb = tuple(keys[t, a]), tuple(keys[t, b])
                edges.setdefault((ka, kb) if ka < kb else (kb, ka), []).append((t, a, b))
        limit = math.cos(math.radians(angle))
        tree_points = []
        for faces in edges.values():
            if len(faces) != 2:
                continue
            (t1, a, b), (t2, _, _) = faces
            if float(normal[t1] @ normal[t2]) > limit:
                continue
            # Convex when the other triangle's centre lies behind this one's plane.
            other = corners[t2].mean(0)
            if float((other - corners[t1, a]) @ normal[t1]) > 0:
                continue
            start, end = corners[t1, a], corners[t1, b]
            length = float(np.linalg.norm(end - start))
            steps = max(1, int(length / max(width * 0.3, self._texel)))
            for i in range(steps + 1):
                tree_points.append(start + (end - start) * (i / steps))
        if not tree_points:
            raise ValueError(f"No convex edge is sharper than {angle} degrees. A smooth or dense mesh has "
                             "no such edges: use cavity() for crevices, or lower the angle.")
        tree = KDTree(len(tree_points))
        for index, point in enumerate(tree_points):
            tree.insert(point, index)
        tree.balance()

        def compute(positions, normals):
            find = tree.find
            return np.fromiter((find(point)[2] for point in positions.tolist()), np.float32, len(positions))

        distance = self._sampled(compute)
        return (1 - _paint_smoothstep(0, width, distance)).astype(np.float32)

    # Painting -------------------------------------------------------------------------

    def _record(self, kind, label, weights, minimum=0.01, value=""):
        changed = np.flatnonzero(weights > minimum).astype(np.int32)
        if not len(changed):
            lo, hi = self.bounds
            raise ValueError(f"{label or kind} paints nothing: its mask is 0 on every texel of "
                             f"{_paint_names([obj.name for obj in self.objects])} (bounds {np.round(lo, 3).tolist()} "
                             f"to {np.round(hi, 3).tolist()}). Check the region against these bounds.")
        # The earlier step this one paints the same place as, as gloss on moss does;
        # they share a close-up.
        def shares(other):
            larger = max(len(changed), len(other))
            return (min(len(changed), len(other)) >= 0.9 * larger
                    and len(np.intersect1d(changed, other, assume_unique=True)) >= 0.9 * larger)

        same = next((index for index in range(len(self._ops) - 1, -1, -1)
                     if shares(self._ops[index]["texels"])), None)
        name = label
        if not label:
            # An unlabelled step is named by what it does and where: "roughness 0.95 on moss".
            name = f"{kind} {value}".strip()
            if same is not None:
                name += f" on {self._ops[same]['name']}"
            if any(op["name"] == name for op in self._ops):
                name += f" ({len(self._ops) + 1})"
        self._ops.append({"kind": kind, "label": label, "name": name, "same": same, "texels": changed,
                          "weights": weights[changed].astype(np.float32)})

    def paint(self, color, mask=None, alpha=1.0, label=None):
        """Paint `color` (display hex) over the masked texels."""
        weights = self._mask(mask) * float(alpha)
        self._record("paint", label, weights, value=color)
        target = np.array(_linear(color), np.float32)
        self.color += (target - self.color) * weights[:, None]
        self._changed |= weights > 0
        return self

    def recolor(self, color, mask=None, shading=1.0, label=None):
        """Change the masked texels to `color` (display hex), keeping their light and dark variation.

        Painted shading, folds and dirt stay; `shading` 0 makes the region flat.
        """
        weights = self._mask(mask)
        self._record("recolor", label, weights, value=color)
        luminance = self.color @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        mean = float((luminance * weights).sum() / max(weights.sum(), 1e-9)) or 1e-6
        ratio = 1 + (np.clip(luminance / mean, 0, 4) - 1) * float(shading)
        target = np.array(_linear(color), np.float32)[None, :] * ratio[:, None]
        self.color += (np.clip(target, 0, 1) - self.color) * weights[:, None]
        self._changed |= weights > 0
        return self

    def roughness(self, value, mask=None, label=None):
        """Set roughness (0 mirror-like, 1 matte) on the masked texels; saved as a glTF roughness map."""
        weights = self._mask(mask)
        self._record("roughness", label, weights, value=f"{float(value):g}")
        self.rough += (float(value) - self.rough) * weights
        self._touched_channels.add("rough")
        return self

    def metallic(self, value, mask=None, label=None):
        """Set metallic (0 or 1 for real surfaces) on the masked texels; saved as a glTF metallic map."""
        weights = self._mask(mask)
        self._record("metallic", label, weights, value=f"{float(value):g}")
        self.metal += (float(value) - self.metal) * weights
        self._touched_channels.add("metal")
        return self

    def relief(self, depth, mask, label=None):
        """Raise (positive) or sink (negative) the masked surface by `depth` metres, as a normal map:
        seams, stitches, grooves, embossing. Use soft masks: a hard edge makes a one-texel ridge."""
        weights = self._mask(mask)
        self._record("relief", label, weights, value=f"{float(depth) * 1000:+g} mm")
        if self._relief is None:
            self._relief = np.zeros(self.count, np.float32)
        self._relief += weights * float(depth)
        return self

    def detail(self, kind, mask=None, tile=None, strength=None, seed=0, label=None):
        """Add a tiling surface pattern (catkit_detail_material's kinds: fabric, leather, wood, metal...)
        to the masked texels' relief, laid in world space so it keeps one scale across parts and seams.
        `tile` is metres per repeat and `strength` the pattern's depth, as in catkit_detail_material."""
        if kind not in CATKIT_SURFACES:
            raise ValueError(f"Unknown surface kind {kind!r}; use one of {', '.join(CATKIT_SURFACES)}.")
        default_tile, default_strength = CATKIT_SURFACES[kind][:2]
        tile = default_tile if tile is None else float(tile)
        strength = default_strength if strength is None else float(strength)
        if tile < self._texel * 24:
            raise ValueError(f"A {tile} m tile is only {tile / self._texel:.0f} texels across at this texture's "
                             f"{1 / self._texel:.0f} texels per metre; the pattern would alias. Use a tile of at "
                             f"least {self._texel * 24:.3f} m or a larger texture.")
        weights = self._mask(mask)
        self._record("detail", label or kind, weights)
        texels = np.flatnonzero(weights > 0)
        pattern = _height(kind, 256, seed).astype(np.float32)
        # Box-project the pattern from the axis each texel faces most, blending near the switches.
        blend = np.abs(self.nrm[texels]) ** 4
        blend /= blend.sum(1, keepdims=True)
        heights = np.zeros(len(texels), np.float32)
        for facing, (u_axis, v_axis) in enumerate(((1, 2), (0, 2), (0, 1))):
            uv = self.pos[texels][:, [u_axis, v_axis]] / tile
            heights += blend[:, facing] * _paint_sample(pattern[..., None], uv)[:, 0]
        if self._relief is None:
            self._relief = np.zeros(self.count, np.float32)
        # The same slope catkit_detail_material's normal maps give at this tile size.
        self._relief[texels] += weights[texels] * heights * (tile * strength / 64)
        return self

    def decal(self, shapes=None, rect=None, axis="-Y", image=None, mask=None, label=None):
        """Paint artwork onto the model as seen from one side: a face, an emblem, a label, a scar.

        `shapes` are catkit_paint_image's shapes, with x and y running 0-1
        across `rect`, which is (left, right, bottom, top) in world metres as
        seen from `axis` ("-Y" the front, "+Y" the back, "+X"/"-X" the sides,
        "+Z" above, "-Z" below), as in catkit_project_uvs. Or pass `image` (a
        Blender image) to place a picture; its alpha is its coverage. Only
        texels facing that side and not hidden behind the painted objects take
        paint, fading where the surface turns away, so nothing reaches the far
        side. Paints over the existing texture: no background is needed.
        """
        if (shapes is None) == (image is None) or rect is None:
            raise ValueError("decal takes rect and either shapes or image.")
        if axis not in _PAINT_DIRECTIONS:
            raise ValueError('axis is "-Y", "+Y", "-X", "+X", "-Z" or "+Z".')
        left, right, bottom, top = rect
        if right == left or top == bottom:
            raise ValueError("rect needs a width and a height.")
        sign, letter = (-1 if axis.startswith("-") else 1), axis[-1]
        u_axis, u_sign, v_axis = {
            ("Y", -1): (0, 1, 2), ("Y", 1): (0, -1, 2),
            ("X", 1): (1, 1, 2), ("X", -1): (1, -1, 2),
            ("Z", 1): (0, 1, 1), ("Z", -1): (0, -1, 1),
        }[(letter, sign)]
        toward = np.array(_PAINT_DIRECTIONS[axis], np.float32)
        x = (self.pos[:, u_axis] * u_sign - left) / (right - left)
        y = (self.pos[:, v_axis] - bottom) / (top - bottom)
        facing = self.nrm @ toward
        candidates = np.flatnonzero((x >= -0.01) & (x <= 1.01) & (y >= -0.01) & (y <= 1.01) & (facing > _PAINT_FACING[0]))
        if not len(candidates):
            lo, hi = self.bounds
            raise ValueError(f"decal rect {tuple(rect)} seen from {axis} covers no surface facing that side. "
                             f"The painted objects span {np.round(lo, 3).tolist()} to {np.round(hi, 3).tolist()}; "
                             f"from {axis}, x runs along world {'XYZ'[u_axis]}"
                             f"{' reversed' if u_sign < 0 else ''} and y along world {'XYZ'[v_axis]}.")
        cx, cy = x[candidates], y[candidates]
        before = self.color[candidates]
        layer = before.copy()
        coverage = np.zeros(len(candidates), np.float32)
        pixel = self._texel / abs(right - left)
        if image is not None:
            pixels = _paint_image_pixels(image)
            sampled = _paint_sample(pixels, np.stack([cx, cy], 1), extend=True)
            alpha = np.clip(sampled[:, 3], 0, 1) * ((cx >= 0) & (cx <= 1) & (cy >= 0) & (cy <= 1))
            layer = layer * (1 - alpha[:, None]) + _paint_decode(sampled[:, :3], image.is_float) * alpha[:, None]
            coverage = alpha.astype(np.float32)
        else:
            for shape in shapes:
                low_x, high_x, low_y, high_y = _paint_box(shape, pixel) or (0, 1, 0, 1)
                near = np.flatnonzero((cx >= low_x) & (cx <= high_x) & (cy >= low_y) & (cy <= high_y))
                amount, color = _paint_shape(shape, cx[near], cy[near], pixel)
                layer[near] = layer[near] * (1 - amount) + color * amount
                coverage[near] = np.maximum(coverage[near], amount[:, 0])
        inked = np.flatnonzero(coverage > 0.001)
        if not len(inked):
            raise ValueError(f"decal shapes cover none of the surface inside rect {tuple(rect)} from {axis}: "
                             "check the shapes' 0-1 coordinates.")
        visible = np.ones(len(candidates), np.float32)
        tree = self._bvh()
        lift = max(self._texel, 1e-5)
        toward_vector = Vector(toward)
        for k in inked:
            origin = Vector(self.pos[candidates[k]]) + toward_vector * lift
            if tree.ray_cast(origin, toward_vector)[0] is not None:
                visible[k] = 0
        weights = _paint_smoothstep(*_PAINT_FACING, facing[candidates]) * visible
        if mask is not None:
            weights *= self._mask(mask)[candidates]
        full = np.zeros(self.count, np.float32)
        full[candidates] = weights * np.minimum(coverage * 4, 1)
        self._record("decal", label, full)
        self.color[candidates] = before + (layer - before) * weights[:, None]
        self._changed[candidates] |= weights > 0
        # How much of the artwork found a surface to land on, measured on a grid over the rect.
        grid = 96
        gy, gx = (np.mgrid[0:grid, 0:grid] + 0.5) / grid
        if image is None:
            ink = np.zeros((grid, grid), np.float32)
            for shape in shapes:
                ink = np.maximum(ink, _paint_shape(shape, gx, gy, 1 / grid)[0][..., 0])
        else:
            ink = np.clip(_paint_sample(_paint_image_pixels(image), np.stack([gx.ravel(), gy.ravel()], 1),
                                        extend=True)[:, 3], 0, 1).reshape(grid, grid)
        landed = np.zeros((grid, grid), bool)
        seen = candidates[weights > 0.5]
        landed[np.clip((y[seen] * grid).astype(int), 0, grid - 1), np.clip((x[seen] * grid).astype(int), 0, grid - 1)] = True
        landed = _paint_grow(landed, 1)
        self._ops[-1]["landed"] = float((ink * landed).sum() / max(ink.sum(), 1e-9))
        self._ops[-1]["toward"] = toward
        return self

    # Saving ----------------------------------------------------------------------------

    def _texels_per_metre(self, texels):
        return 1 / max(float(np.median(self._tri_texel[self._tri[texels]].mean(1))), 1e-9)

    def _write(self, image, values, colorspace, changed, pad, encode=False, base=None):
        """Write per-texel values into an image and fill the gutters within `pad` of what
        changed (all of them when `changed` is None). A new image starts at `base`, the
        value of everything unpainted, so its untouched gutters need no fill."""
        channels = values.shape[1]
        if image is None:
            image = bpy.data.images.new(f"{self.name} {colorspace}", self._cols, self._rows, alpha=False)
            pixels = np.ones((self._rows, self._cols, 4), np.float32)
            if base is not None:
                pixels[..., :channels] = base
            image.colorspace_settings.name = colorspace
        else:
            pixels = _paint_image_pixels(image)
        grid = pixels[..., :channels].reshape(-1, channels)
        grid[self._pix] = _srgb(values) if encode else values
        grid = grid.reshape(self._rows, self._cols, channels)
        known = np.zeros(self._rows * self._cols, bool)
        known[self._pix] = True
        known = known.reshape(self._rows, self._cols)
        if changed is None:
            region = ~known
        else:
            touched = np.zeros(self._rows * self._cols, bool)
            touched[self._pix[changed]] = True
            region = _paint_grow(touched.reshape(self._rows, self._cols), pad) & ~known
        if region.any():
            # Fill only the box around the region; pull-push needs the islands nearby.
            rows, cols = np.flatnonzero(region.any(1)), np.flatnonzero(region.any(0))
            r0, r1 = max(rows[0] - 2 * pad, 0), min(rows[-1] + 2 * pad + 1, self._rows)
            c0, c1 = max(cols[0] - 2 * pad, 0), min(cols[-1] + 2 * pad + 1, self._cols)
            box, inside = grid[r0:r1, c0:c1], region[r0:r1, c0:c1]
            box[inside] = _paint_fill(box, known[r0:r1, c0:c1])[inside]
        pixels[..., :channels] = grid
        image.pixels.foreach_set(pixels.ravel())
        if image.file_format == "JPEG":
            # Packing changed pixels stores a PNG, several times the size of an imported
            # JPEG atlas, so pack a JPEG instead. Encode it from an unpacked copy: save()
            # on a packed image repacks its old bytes, dropping the paint.
            with tempfile.TemporaryDirectory() as folder:
                path = os.path.join(folder, "paint.jpg")
                copy = bpy.data.images.new(f"{image.name} JPEG", *image.size, alpha=False)
                try:
                    copy.pixels.foreach_set(pixels.ravel())
                    copy.filepath_raw, copy.file_format = path, "JPEG"
                    copy.save(quality=90)
                finally:
                    bpy.data.images.remove(copy)
                with open(path, "rb") as stream:
                    data = stream.read()
            image.pack(data=data, data_len=len(data))
            # Load the packed JPEG back so the image is clean: the exporter then uses
            # these bytes, and the job's own pack() before saving keeps them.
            image.reload()
        else:
            image.pack()
        return image

    def save(self, pad=8):
        """Write the painted maps into the model's material and report what each step covered.

        Prints one line per step (texels, share of the surface, texel density,
        how much of a decal landed) and returns the base colour image. The
        preview after the job adds close-ups of the steps, up to six.
        """
        if self._saved:
            raise ValueError("This surface is already saved; start a new catkit_paint_surface to paint again.")
        self._saved = True
        # Everything that needs the texels' points first, then let them go before
        # the full-size images are written: that is the job's memory peak.
        normals = self._normals() if self._relief is not None else None
        self._report()
        self.pos = self.nrm = self._bary = self._tree = self._cell_cache = None
        changed = None if self.own else np.flatnonzero(self._changed)
        if self.own and not self.image.is_float:
            self.image.colorspace_settings.name = "sRGB"
        # An untouched colour texture is left as it was, not re-encoded.
        image = self.image if changed is not None and not len(changed) else \
            self._write(self.image, self.color, "sRGB", changed, pad, encode=not self.image.is_float)
        maps = {"color": image}
        rough_varies = float(self.rough.max() - self.rough.min()) > 1e-3
        metal_varies = float(self.metal.max() - self.metal.min()) > 1e-3
        if self._touched_channels or (self.own and (rough_varies or metal_varies)):
            if rough_varies or metal_varies:
                values = np.stack([np.ones(self.count, np.float32), self.rough, self.metal], 1)
                # Unpainted surface keeps its usual value; only what differs needs padding.
                base = np.array([1, np.median(self.rough), np.median(self.metal)], np.float32)
                differs = None if self.own else np.flatnonzero(np.abs(values - base).max(1) > 1e-3)
                maps["orm"] = self._write(None, values, "Non-Color", differs, pad, base=base)
                maps["orm"].name = f"{self.name} roughness metallic"
        if normals is not None:
            flat = np.array([0.5, 0.5, 1], np.float32)
            differs = None if self.own else np.flatnonzero(np.abs(normals - flat).max(1) > 1e-3)
            maps["normal"] = self._write(None, normals, "Non-Color", differs, pad, base=flat)
            maps["normal"].name = f"{self.name} normal"
        self._wire(maps, rough_varies, metal_varies)
        self._print_report()
        return image

    def _normals(self):
        """Tangent-space normals (as 0-1 colours) from the painted relief, combined with any existing normal map."""
        slope_u = np.zeros(self.count, np.float32)
        slope_v = np.zeros(self.count, np.float32)
        raised = np.flatnonzero(self._relief != 0)
        if len(raised):
            # Differences only around the relief, in its box with a margin for the gutters.
            x, y = self._pix[raised] % self._cols, self._pix[raised] // self._cols
            c0, c1 = max(int(x.min()) - 4, 0), min(int(x.max()) + 5, self._cols)
            r0, r1 = max(int(y.min()) - 4, 0), min(int(y.max()) + 5, self._rows)
            px, py = self._pix % self._cols, self._pix // self._cols
            near = np.flatnonzero((px >= c0) & (px < c1) & (py >= r0) & (py < r1))
            grid = np.zeros((r1 - r0, c1 - c0, 1), np.float32)
            known = np.zeros((r1 - r0, c1 - c0), bool)
            grid[py[near] - r0, px[near] - c0, 0] = self._relief[near]
            known[py[near] - r0, px[near] - c0] = True
            grid = np.pad(_paint_fill(grid, known)[..., 0], 1, mode="edge")
            gx, gy = px[near] - c0 + 1, py[near] - r0 + 1
            texel = self._tri_texel[self._tri[near]]
            slope_u[near] = (grid[gy, gx + 1] - grid[gy, gx - 1]) / (2 * np.maximum(texel[:, 0], 1e-9))
            slope_v[near] = (grid[gy + 1, gx] - grid[gy - 1, gx]) / (2 * np.maximum(texel[:, 1], 1e-9))
        existing = self._existing_normal_map()
        if existing is not None:
            # Add the existing map's slopes, so painted relief sits on top of it.
            normal = existing * 2 - 1
            slope_u -= normal[:, 0] / np.maximum(normal[:, 2], 0.05)
            slope_v -= normal[:, 1] / np.maximum(normal[:, 2], 0.05)
        normal = np.stack([-slope_u, -slope_v, np.ones(self.count, np.float32)], 1)
        normal /= np.linalg.norm(normal, axis=1, keepdims=True)
        return (normal * 0.5 + 0.5).astype(np.float32)

    def _existing_normal_map(self):
        if self.own:
            return None
        for material in {material for material in self._materials() if material is not None}:
            shader = _paint_shader(material)
            normal_map = _paint_node_input(shader, "Normal") if shader else None
            if normal_map is not None and normal_map.type == "NORMAL_MAP":
                node = _paint_node_input(normal_map, "Color")
                if node is None or node.type != "TEX_IMAGE" or node.image is None \
                        or normal_map.uv_map not in ("", self.uv_name) or _paint_uv_name(node, self.objects[0].data) != self.uv_name:
                    continue
                # Sampled at each texel's UV, so a map of another size still lines up.
                uv = np.einsum("nk,nkd->nd", self._bary, self._tri_uv[self._tri])
                normal = _paint_sample(_paint_image_pixels(node.image)[..., :3], uv) * 2 - 1
                strength = normal_map.inputs["Strength"].default_value
                normal[:, :2] *= strength
                return normal * 0.5 + 0.5
        return None

    def _shows_texture(self, material, image=None):
        shader = _paint_shader(material)
        node = _paint_find_image(_paint_node_input(shader, "Base Color")) if shader else None
        return node is not None and node.image == (image or self.image)

    def _wire(self, maps, rough_varies, metal_varies):
        """Connect the maps to Principled inputs the glTF exporter recognises."""
        if self.own:
            material = bpy.data.materials.new(f"{_PAINT_MATERIAL}: {self.name}")
            material.use_nodes = True
            for obj in self.objects:
                slots = obj.material_slots
                kept = self._paints is not None and any(
                    slot.material is not None and not self._paints(slot.material)
                    for index, slot in enumerate(slots)
                    if any(polygon.material_index == index for polygon in obj.data.polygons))
                if self._paints is None or not slots:
                    obj.data.materials.clear()
                    obj.data.materials.append(material)
                else:
                    # Only the painted slots change; a glowing crystal face keeps its material.
                    for slot in slots:
                        if self._paints(slot.material):
                            slot.material = material
                _paint_order_uvs(obj, kept)
                tags = obj.data.attributes.get("catkit_palette_gradient")
                if tags is not None:
                    obj.data.attributes.remove(tags)
            materials = [material]
        else:
            # Only the materials showing this texture; other slots, used or not, stay as they are.
            materials = sorted({m for m in self._materials() if self._shows_texture(m)}, key=lambda m: m.name)
        for material in materials:
            tree = material.node_tree
            nodes, links = tree.nodes, tree.links
            shader = _paint_shader(material)
            if self.own:
                coords = nodes.new("ShaderNodeUVMap")
                coords.uv_map = self.uv_name
                base = nodes.new("ShaderNodeTexImage")
                base.image = maps["color"]
                links.new(coords.outputs["UV"], base.inputs["Vector"])
                links.new(base.outputs["Color"], shader.inputs["Base Color"])
                shader.inputs["Roughness"].default_value = float(np.median(self.rough))
                shader.inputs["Metallic"].default_value = float(np.median(self.metal))
            else:
                base = _paint_find_image(_paint_node_input(shader, "Base Color"))
                coords = _paint_node_input(base, "Vector")
            if "orm" in maps:
                texture = nodes.new("ShaderNodeTexImage")
                texture.image = maps["orm"]
                if coords is not None:
                    links.new(coords.outputs[0], texture.inputs["Vector"])
                split = nodes.new("ShaderNodeSeparateColor")
                links.new(texture.outputs["Color"], split.inputs["Color"])
                if rough_varies:
                    links.new(split.outputs["Green"], shader.inputs["Roughness"])
                else:
                    shader.inputs["Roughness"].default_value = float(self.rough[0])
                if metal_varies:
                    links.new(split.outputs["Blue"], shader.inputs["Metallic"])
                else:
                    shader.inputs["Metallic"].default_value = float(self.metal[0])
            elif "rough" in self._touched_channels or "metal" in self._touched_channels:
                # One value everywhere: a constant replaces whatever map fed it.
                for socket, value in (("Roughness", self.rough[0]), ("Metallic", self.metal[0])):
                    for link in list(shader.inputs[socket].links):
                        links.remove(link)
                    shader.inputs[socket].default_value = float(value)
            if "normal" in maps:
                texture = nodes.new("ShaderNodeTexImage")
                texture.image = maps["normal"]
                if coords is not None:
                    links.new(coords.outputs[0], texture.inputs["Vector"])
                normal_map = nodes.new("ShaderNodeNormalMap")
                normal_map.uv_map = self.uv_name
                links.new(texture.outputs["Color"], normal_map.inputs["Color"])
                links.new(normal_map.outputs["Normal"], shader.inputs["Normal"])

    def _report(self):
        texels = np.bincount(self._tri_obj[self._tri], minlength=len(self.objects))
        names = _paint_names([self.objects[i].name for i in np.argsort(-texels, kind="stable")])
        if len(self.objects) > 1:
            names = f"{len(self.objects)} objects ({names})"
        density = self._texels_per_metre(np.arange(self.count))
        lines = [f"Surface paint on {names}: {self._cols}x{self._rows} "
                 + (f"new texture on UV map CatKitPaint ({self.reason})" if self.own
                    else f"texture {self.image.name} on UV map {self.uv_name}")
                 + f", {self.count:,} texels, {density:.0f} texels per metre."]
        if self.own and self._lost:
            lines.append("  Note: the new texture's material is opaque with no emission, so "
                         + ", ".join(sorted(self._lost)) + " is gone; leave those objects out of the paint.")
        if not self.own and self._overlap > 0.005:
            lines.append(f"  Note: {self._overlap:.1%} of texels are shared by two places on the model "
                         "(overlapping UVs); paint there shows in both.")
        tri_density = 1 / np.maximum(self._tri_texel.mean(1), 1e-9)
        for op in self._ops:
            name = op["name"]
            texels = op["texels"]
            share = op["weights"].sum() / self.count
            local = self._texels_per_metre(texels)
            line = f"  {name}: {op['kind']} on {len(texels):,} texels ({share:.1%} of the surface), {local:.0f} texels/m"
            parts = np.bincount(self._tri_obj[self._tri[texels]], minlength=len(self.objects))
            if len(self.objects) > 1:
                line += ", on " + _paint_names([self.objects[i].name for i in np.argsort(-parts, kind="stable")
                                                if parts[i]], 3)
            if "landed" in op:
                line += f"; {op['landed']:.0%} of the artwork landed on surface facing that side"
            stretched = (tri_density[self._tri[texels]] < density * 0.35).mean()
            if stretched > 0.1:
                line += f"; {stretched:.0%} of it is on UVs stretched under a third of the usual density (blurry there)"
            lines.append(line + ".")
            if "landed" in op and op["landed"] < 0.85:
                lines.append(f"    {1 - op['landed']:.0%} of '{name}' fell past the silhouette, on surface turned "
                             "away, or behind another part: move it inside the part's outline or paint from another side.")
        self._lines = lines
        self._spots()

    def _print_report(self):
        """Print the report, ending with the model's material count once the maps are wired."""
        scene = self.objects[0].users_scene[0]
        materials = {slot.material.name for obj in scene.objects if obj.type == "MESH"
                     for index in {polygon.material_index for polygon in obj.data.polygons}
                     for slot in obj.material_slots[index:index + 1] if slot.material}
        self._lines.append(f"  The model now has {len(materials)} material{'s' if len(materials) != 1 else ''}"
                           + (": one painted texture, so placed copies can tint it only as a whole, not per "
                              "palette colour." if self.own and self.reason.startswith("a palette model") else "."))
        print("\n".join(self._lines))

    def _spots(self):
        """Close-up cameras for the painted places, for the preview after the job.

        Every step gets a close-up of its own while there is room. A step spread
        over the model (moss, dirt) is shown where it is densest, and a step at a
        place already shown (gloss on its moss, a darker core inside it) takes its
        next densest place, or joins that close-up's label. A step painting the
        same texels as an earlier one joins its label. Room left over goes to a
        second place of the spread steps. Each camera looks from the side that
        sees most of the place, so it never ends up inside the model or behind a part.
        """
        lo, hi = self.pos.min(0), self.pos.max(0)
        size = max(float(np.linalg.norm(hi - lo)), 1e-6)
        self._spot_tree = self._bvh()
        rng = np.random.default_rng(0)
        shown = []  # [center, radius, labels, spot]
        # Several surfaces in one job share the preview's close-ups.
        room = _PAINT_SPOT_LIMIT - len(_PAINT_SPOTS)
        panel_of = {}
        missed = []

        def near(center, radius):
            return next((panel for panel in shown if np.linalg.norm(center - panel[0]) < 0.3 * max(radius, panel[1])
                         and 0.5 < radius / panel[1] < 2), None)

        def show(op, fresh, label, minimum=0.0):
            """The densest place a camera sees well: cavity paint can sit where no camera reaches."""
            spots = [self._spot_camera(op, texels, center, radius, rng) for center, radius, texels in fresh]
            best = max(spot["visible"] for spot in spots)
            if best < minimum:
                return None
            place, spot = next((place, spot) for place, spot in zip(fresh, spots) if spot["visible"] >= best * 0.5)
            shown.append([place[0], place[1], [label], spot])
            _PAINT_SPOTS.append(spot)
            return place

        places = {}
        for index, op in enumerate(self._ops):
            if op["same"] is not None and op["same"] in panel_of:
                panel_of[op["same"]][2].append(op["name"])
                panel_of[index] = panel_of[op["same"]]
                continue
            places[index] = self._spot_places(op, size, rng)
            fresh = [place for place in places[index] if near(place[0], place[1]) is None]
            if fresh and len(shown) < room:
                place = show(op, fresh, op["name"])
                panel_of[index] = shown[-1]
                places[index] = [other for other in places[index] if other is not place]
                continue
            panel = next((near(center, radius) for center, radius, _ in places[index]
                          if near(center, radius) is not None), None)
            if panel is not None:
                panel[2].append(op["name"])
                panel_of[index] = panel
            else:
                missed.append(op["name"])
        # Room left over: a second place for steps spread over the model.
        for index, rest in places.items():
            fresh = [place for place in rest if near(place[0], place[1]) is None]
            if fresh and len(shown) < room:
                # Only a clear view earns a second close-up.
                show(self._ops[index], fresh, f"{self._ops[index]['name']} (2)", minimum=0.08)
        for panel in shown:
            panel[3]["label"] = " + ".join(panel[2])
        if missed:
            self._lines.append(f"  No close-up for {_paint_names(missed)}: the preview shows "
                               f"{_PAINT_SPOT_LIMIT} at most.")
        self._spot_tree = None

    def _spot_places(self, op, size, rng):
        """Up to three (center, radius, texels) places for a step's close-ups, densest first.

        A compact step is one place. A step spread over the model gives the
        densest patches about a quarter of the model across.
        """
        texels = op["texels"][op["weights"] > 0.25]
        if not len(texels):
            texels = op["texels"]
        points = self.pos[texels]
        center = points.mean(0)
        radius = float(np.percentile(np.linalg.norm(points - center, axis=1), 95))
        if radius <= size * 0.25:
            return [(center, max(radius, size * 0.06), texels)]
        sample = texels[rng.choice(len(texels), min(1500, len(texels)), replace=False)]
        points = self.pos[sample]
        reach = size * 0.12
        close = np.linalg.norm(points[:, None] - points[None], axis=2) < reach
        free = np.ones(len(sample), bool)
        places = []
        while len(places) < 3 and free.sum() >= max(8, len(sample) // 50):
            counts = np.where(free, (close & free[None]).sum(1), -1)
            members = close[int(np.argmax(counts))] & free
            center = points[members].mean(0)
            radius = float(np.percentile(np.linalg.norm(points[members] - center, axis=1), 95))
            places.append((center, max(radius, size * 0.06), sample[members]))
            free &= ~members
        return places

    def _spot_camera(self, op, texels, center, radius, rng):
        """A close-up camera on one place, from the side and distance that see most of it."""
        tree = self._spot_tree
        sample = texels[rng.choice(len(texels), min(48, len(texels)), replace=False)]
        mean = self.nrm[texels].mean(0)
        candidates = [op.get("toward")] if op.get("toward") is not None else []
        if np.linalg.norm(mean) > 0.3:
            candidates.append(mean)
        candidates += [(0, -1, 0.3), (0.7, -0.7, 0.3), (-0.7, -0.7, 0.3), (1, 0, 0.3), (-1, 0, 0.3),
                       (0, 1, 0.3), (0.7, 0.7, 0.3), (-0.7, 0.7, 0.3), (0, 0, 1), (0.6, -0.6, -0.5)]
        views = []
        # Nearer cameras come after the usual distance, for places other parts crowd.
        for direction, distance in [(d, radius * k) for k in (2.6, 1.5) for d in candidates]:
            direction = np.array(direction, np.float64)
            direction = direction / np.linalg.norm(direction) + np.array([0.0, 0.0, 0.25])
            direction /= np.linalg.norm(direction)
            camera = center + direction * distance
            seen = 0
            for texel in sample:
                toward = camera - self.pos[texel]
                length = float(np.linalg.norm(toward))
                if float(self.nrm[texel] @ toward) <= 0:
                    continue
                origin = self.pos[texel] + self.nrm[texel] * max(self._texel, 1e-5)
                if tree.ray_cast(origin.tolist(), (toward / length).tolist(), length)[0] is None:
                    seen += 1
            views.append((seen, camera))
        # The decal's side, the surface's own facing or the front, unless another sees clearly more.
        most = max(seen for seen, _ in views)
        best_seen, best = next(view for view in views if view[0] >= most * 0.85)
        return {"label": op["name"], "location": [float(v) for v in center],
                "camera": [float(v) for v in best], "visible": round(best_seen / len(sample), 2)}


def catkit_paint_surface(obj, size=1024, own=None, name=None):
    """Paint an object (or a list sharing one texture) by place on the model: make masks,
    paint through them and call save().

    A model whose base colour is one image laid out once over its UVs (an
    imported or Tripo model) is painted in that image. Otherwise - flat
    colours, a palette atlas, tiling detail maps, mirrored UVs, or own=True -
    the objects get a new `size` texture on a UV map of their own, baked from
    their current colours, roughness and metallic, and one shared material.
    """
    return CatkitSurface(obj, size=size, own=own, name=name)
