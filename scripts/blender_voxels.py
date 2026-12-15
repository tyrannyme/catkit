"""Voxel grids for CatKit jobs: shapes, text layers and voxelized meshes become one
watertight mesh per grid, coloured from a shared palette strip, and MagicaVoxel .vox
files read into grids and write back out."""

import base64
import json
import math
import re
import struct
import textwrap

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


_VOXEL_PROPERTY = "catkit_voxels"
_VOXEL_PALETTE = "catkit_voxel_palette"
_VOXEL_UV = "VoxelPalette"
_VOXEL_AXIS_LIMIT = 256
_BUILD_AXIS_LIMIT = 1024
_VOXEL_COUNT_LIMIT = 600_000
_FACES = (
    # Normal, then the four corners of the face on that side, counter-clockwise
    # from outside, as offsets from the voxel's minimum corner.
    ((1, 0, 0), ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1))),
    ((-1, 0, 0), ((0, 0, 0), (0, 0, 1), (0, 1, 1), (0, 1, 0))),
    ((0, 1, 0), ((0, 1, 0), (0, 1, 1), (1, 1, 1), (1, 1, 0))),
    ((0, -1, 0), ((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1))),
    ((0, 0, 1), ((0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1))),
    ((0, 0, -1), ((0, 0, 0), (0, 1, 0), (1, 1, 0), (1, 0, 0))),
)


def _hex(value):
    if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return value.lower()
    if (isinstance(value, (tuple, list)) and len(value) in (3, 4)
            and all(isinstance(c, (int, float)) and 0 <= c <= 1 for c in value)):
        return "#" + "".join(f"{round(c * 255):02x}" for c in value[:3])
    return None


class CatkitVoxelGrid:
    """A sparse voxel grid. Voxel (x, y, z) is the cube from (x, y, z) to
    (x + 1, y + 1, z + 1) in grid units; one unit is `size` metres, Z is up and the
    front faces -Y. Shapes take positions in the same units, so a sphere centred at
    (8, 8, 8) with radius 4 covers voxels 4..11. Colours are project palette names
    ("Oak", or a ramp tone "Oak.shadow" / "Oak.highlight") or "#rrggbb"; None
    erases. Every method returns the grid, so calls chain.
    """

    def __init__(self, size=1 / 16, palette=None):
        if not isinstance(size, (int, float)) or not 0.001 <= size <= 10:
            raise ValueError("Voxel size is metres per voxel, between 0.001 and 10 (1/16 is common).")
        self.size = float(size)
        self.palette = palette
        self.voxels = {}

    # Colours -----------------------------------------------------------------

    def _color(self, value):
        if value is None:
            return None
        color = _hex(value)
        if color:
            return color
        if isinstance(value, str) and self.palette:
            name, dot, tone = value.rpartition(".")
            if not dot or tone.lower() not in ("base", "shadow", "highlight"):
                name, tone = value, ""
            for entry in self.palette.get("colors", []):
                if entry["name"].lower() != name.lower():
                    continue
                key = {"": "color", "base": "color", "shadow": "shadow",
                       "highlight": "highlight"}.get(tone.lower())
                if key is None:
                    raise ValueError(f"Unknown tone {tone!r}; use {name}, {name}.shadow or {name}.highlight.")
                return entry.get(key, entry["color"]).lower()
        names = ", ".join(entry["name"] for entry in (self.palette or {}).get("colors", []))
        raise ValueError(
            f"Unknown voxel colour {value!r}. Use '#rrggbb'"
            + (f" or a palette colour: {names}." if names else " or pass paletteId for named colours."))

    # Editing -----------------------------------------------------------------

    def _put(self, key, color):
        if color is None:
            self.voxels.pop(key, None)
        else:
            self.voxels[key] = color

    def set(self, x, y, z, color):
        """Set or erase (color=None) one voxel."""
        self._put((int(x), int(y), int(z)), self._color(color))
        return self

    def get(self, x, y, z):
        """The voxel's "#rrggbb" colour, or None when it is empty."""
        return self.voxels.get((int(x), int(y), int(z)))

    def box(self, start, end, color):
        """Fill every voxel from start to end, both corners included."""
        color = self._color(color)
        (x0, x1), (y0, y1), (z0, z1) = (sorted((int(a), int(b))) for a, b in zip(start, end))
        self._check_extent(x1 - x0, y1 - y0, z1 - z0)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                for z in range(z0, z1 + 1):
                    self._put((x, y, z), color)
        return self

    def ellipsoid(self, center, radii, color):
        """Fill voxels whose centres lie inside an ellipsoid; radii may be one number."""
        color = self._color(color)
        radii = (radii,) * 3 if isinstance(radii, (int, float)) else tuple(radii)
        if any(r <= 0 for r in radii):
            raise ValueError("Ellipsoid radii must be positive.")
        ranges = [range(math.floor(c - r), math.ceil(c + r)) for c, r in zip(center, radii)]
        self._check_extent(*(len(r) for r in ranges))
        for x in ranges[0]:
            for y in ranges[1]:
                for z in ranges[2]:
                    if sum(((p + .5 - c) / r) ** 2 for p, c, r in zip((x, y, z), center, radii)) <= 1:
                        self._put((x, y, z), color)
        return self

    def cylinder(self, base, radius, height, color, axis="Z", top_radius=None):
        """Fill a cylinder from the centre of its base along +axis; a different
        top_radius makes a cone or frustum (0 for a point)."""
        if axis not in ("X", "Y", "Z"):
            raise ValueError("Cylinder axis must be X, Y or Z.")
        top = radius if top_radius is None else top_radius
        if radius < 0 or top < 0 or max(radius, top) <= 0 or height <= 0:
            raise ValueError("Cylinder needs a positive height and radius.")
        color = self._color(color)
        a = "XYZ".index(axis)
        u, v = [i for i in range(3) if i != a]
        widest = max(radius, top)
        ranges = [None] * 3
        ranges[a] = range(math.floor(base[a]), math.ceil(base[a] + height))
        ranges[u] = range(math.floor(base[u] - widest), math.ceil(base[u] + widest))
        ranges[v] = range(math.floor(base[v] - widest), math.ceil(base[v] + widest))
        self._check_extent(*(len(r) for r in ranges))
        for p in (Vector((x, y, z)) for x in ranges[0] for y in ranges[1] for z in ranges[2]):
            t = (p[a] + .5 - base[a]) / height
            if not 0 <= t <= 1:
                continue
            r = radius + (top - radius) * t
            if (p[u] + .5 - base[u]) ** 2 + (p[v] + .5 - base[v]) ** 2 <= r * r:
                self._put((int(p.x), int(p.y), int(p.z)), color)
        return self

    def layers(self, layers, key, origin=(0, 0, 0)):
        """Paint horizontal slices drawn as text, bottom slice first.

        Each slice is a multi-line string (or list of rows) seen from above: the
        first row is the back (+Y), the last the front (-Y), columns run +X. Each
        character maps to a colour through `key`; "." and spaces are left alone,
        and a key mapping to None erases. Indentation shared by a slice's rows is
        removed, so start rows with "." where a slice's leading cells are empty. The last row's first column lands on
        `origin`.
        """
        if isinstance(layers, str):
            raise ValueError("Pass a list of slices, bottom first, even for one slice.")
        colors = {char: self._color(value) for char, value in key.items()}
        ox, oy, oz = (int(c) for c in origin)
        for z, layer in enumerate(layers):
            rows = (textwrap.dedent(layer).strip("\n").split("\n") if isinstance(layer, str)
                    else list(layer))
            rows = [row.rstrip() for row in rows]
            for back, row in enumerate(rows):
                y = oy + len(rows) - 1 - back
                for x, char in enumerate(row):
                    if char in ". ":
                        continue
                    if char not in colors:
                        raise ValueError(f"Slice {z} uses {char!r}, which the key does not map.")
                    self._put((ox + x, y, oz + z), colors[char])
        return self

    def mirror(self, axis="X", at=0):
        """Copy every voxel across the plane axis = at, in grid units: with
        at=0 the voxel at x=2 copies to x=-3; at=8.5 keeps the column x=8 in place."""
        if axis not in ("X", "Y", "Z"):
            raise ValueError("Mirror axis must be X, Y or Z.")
        a = "XYZ".index(axis)
        for key, color in list(self.voxels.items()):
            mirrored = list(key)
            mirrored[a] = round(2 * at - 1 - key[a])
            self.voxels[tuple(mirrored)] = color
        return self

    def move(self, dx=0, dy=0, dz=0):
        """Shift every voxel by whole voxels."""
        self.voxels = {(x + int(dx), y + int(dy), z + int(dz)): color
                       for (x, y, z), color in self.voxels.items()}
        return self

    def paint(self, recolor):
        """Recolour voxels: recolor(x, y, z, color) returns a colour, the same
        "#rrggbb", or None to erase. Use it for hand-placed shading, such as a
        darker bottom row or highlights on top faces."""
        for key, color in list(self.voxels.items()):
            self._put(key, self._color(recolor(*key, color)))
        return self

    def copy(self):
        """A copy of the grid, to change without changing this one."""
        grid = CatkitVoxelGrid(self.size, self.palette)
        grid.voxels = dict(self.voxels)
        return grid

    def voxelize(self, obj, color=None, solid=True, remove=True):
        """Fill the voxels a mesh object covers, in its world position: grid
        coordinates times `size` are Blender metres until build moves the result.

        solid=True fills voxels whose centres are inside a closed mesh, as the
        grid's own shapes do; solid=False fills the voxels its surface passes
        through, for open or thin parts. A part too thin to hold any voxel centre
        falls back to its shell. Without `color`, its first material's base
        colour is used. The object is deleted
        afterwards unless remove=False, so it does not export beside the voxels.
        """
        if obj.type != "MESH":
            raise ValueError("Voxelize needs a mesh object.")
        if color is None:
            color = _material_color(obj)
            if color is None:
                raise ValueError(f"{obj.name} has no plain material colour; pass color=.")
        color = self._color(color)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            verts = [evaluated.matrix_world @ v.co / self.size for v in mesh.vertices]
            polys = [tuple(p.vertices) for p in mesh.polygons]
        finally:
            evaluated.to_mesh_clear()
        if not polys:
            raise ValueError(f"{obj.name} has no faces to voxelize.")
        tree = BVHTree.FromPolygons(verts, polys)
        low = [math.floor(min(v[k] for v in verts)) for k in range(3)]
        high = [math.ceil(max(v[k] for v in verts)) for k in range(3)]
        self._check_extent(*(h - l for l, h in zip(low, high)))
        filled = set()
        if solid:
            for x in range(low[0], high[0]):
                for y in range(low[1], high[1]):
                    hits = _column_hits(tree, x + .5003, y + .4991, low[2] - 1, high[2] + 1)
                    for z in range(low[2], high[2]):
                        if sum(1 for hit in hits if hit < z + .5) % 2:
                            filled.add((x, y, z))
        if not filled:
            for x in range(low[0], high[0]):
                for y in range(low[1], high[1]):
                    for z in range(low[2], high[2]):
                        centre = Vector((x + .5, y + .5, z + .5))
                        nearest = tree.find_nearest(centre, .87)[0]
                        if nearest is not None and all(-.5 <= nearest[k] - centre[k] < .5 for k in range(3)):
                            filled.add((x, y, z))
        for key in filled:
            self.voxels[key] = color
        if remove:
            bpy.data.objects.remove(obj, do_unlink=True)
        return self

    # Measuring ---------------------------------------------------------------

    @property
    def count(self):
        return len(self.voxels)

    @property
    def bounds(self):
        """((min x, y, z), (max x, y, z)) of filled voxels, both included."""
        if not self.voxels:
            return None
        keys = self.voxels.keys()
        return (tuple(min(k[i] for k in keys) for i in range(3)),
                tuple(max(k[i] for k in keys) for i in range(3)))

    @property
    def colors(self):
        return sorted(set(self.voxels.values()))

    def _check_extent(self, *extents):
        if any(extent > _BUILD_AXIS_LIMIT for extent in extents):
            raise ValueError(f"That shape spans over {_BUILD_AXIS_LIMIT} voxels; check its units "
                             "(grid voxels, not metres) or use a larger voxel size.")

    # Building ----------------------------------------------------------------

    def build(self, name="Voxels", origin="bottom", scene=None):
        """Mesh the grid as one object in the job scene and return it.

        Only faces between a voxel and empty space are kept; touching faces of
        one colour merge into larger polygons, so the mesh stays watertight and
        cheap. All voxel meshes in a job share one material whose palette strip
        holds up to 255 colours, sampled with nearest filtering.
        origin="bottom" centres X/Y and stands the base on Z=0, "center" centres
        all three, and "grid" keeps voxel (0, 0, 0) at the world origin, for
        tiles that must snap together. An existing object with this name is
        replaced, so a refinement can rebuild a model in place.
        """
        if not self.voxels:
            raise ValueError("The voxel grid is empty; fill some voxels before building.")
        if origin not in ("bottom", "center", "grid"):
            raise ValueError('Origin must be "bottom", "center" or "grid".')
        if len(self.voxels) > _VOXEL_COUNT_LIMIT:
            raise ValueError(f"{len(self.voxels)} voxels is over the {_VOXEL_COUNT_LIMIT} limit; "
                             "use a larger voxel size.")
        low, high = self.bounds
        extent = [h - l + 1 for l, h in zip(low, high)]
        if max(extent) > _BUILD_AXIS_LIMIT:
            raise ValueError(f"The grid spans {extent[0]}x{extent[1]}x{extent[2]} voxels, over "
                             f"{_BUILD_AXIS_LIMIT} on an axis. Use a larger voxel size or build parts "
                             "as separate grids.")
        scene = scene or bpy.context.scene
        if origin == "grid":
            shift = (0, 0, 0)
        else:
            shift = (-(low[0] + high[0] + 1) / 2, -(low[1] + high[1] + 1) / 2,
                     -low[2] if origin == "bottom" else -(low[2] + high[2] + 1) / 2)
        old = bpy.data.objects.get(name)
        if old is not None and old.name in scene.objects:
            old_mesh = old.data
            bpy.data.objects.remove(old, do_unlink=True)
            if old_mesh is not None and old_mesh.users == 0:
                bpy.data.meshes.remove(old_mesh)
        material, slots = _palette_material(scene, self.colors, self.palette)
        mesh = bpy.data.meshes.new(name)
        _mesh_voxels(mesh, self.voxels, self.size, shift, slots)
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        scene.collection.objects.link(obj)
        obj[_VOXEL_PROPERTY] = _encode_grid(self, shift)
        return obj

    def save_vox(self, path):
        """Write the grid as a one-model MagicaVoxel file."""
        _write_vox(path, [(self, (0, 0, 0), "Voxels")])
        return path


def _material_color(obj):
    for material in obj.data.materials:
        if material is None:
            continue
        if material.use_nodes and material.node_tree:
            for node in material.node_tree.nodes:
                if node.type == "BSDF_PRINCIPLED":
                    socket = node.inputs["Base Color"]
                    if socket.is_linked:
                        return None
                    return _hex(_voxel_srgb(socket.default_value))
        return _hex(_voxel_srgb(material.diffuse_color))
    return None


def _voxel_srgb(linear):
    """Blender keeps material colours linear; the palette strip is sRGB."""
    return tuple(12.92 * c if c <= .0031308 else 1.055 * c ** (1 / 2.4) - .055
                 for c in (max(0.0, min(1.0, c)) for c in linear[:3]))


def _column_hits(tree, x, y, z0, z1):
    """Heights where a vertical ray through (x, y) crosses the surface."""
    hits, z = [], z0
    while z < z1:
        location, _, _, _ = tree.ray_cast(Vector((x, y, z)), Vector((0, 0, 1)), z1 - z)
        if location is None:
            break
        hits.append(location.z)
        z = location.z + 1e-4
    return hits


def _palette_material(scene, colors, palette=None):
    """The job's shared voxel material and the strip slot of each colour.

    A new strip starts with every project palette colour and tone in palette
    order, so models built on one palette share an identical strip and a
    release ships it once.
    """
    seed = []
    for entry in (palette or {}).get("colors", []):
        for key in ("color", "shadow", "highlight"):
            color = _hex(entry.get(key))
            if color and color not in seed:
                seed.append(color)
    seed = seed[:_VOXEL_AXIS_LIMIT - 1]
    material = None
    for obj in scene.objects:
        if obj.type == "MESH":
            material = next((m for m in obj.data.materials if m is not None and m.get(_VOXEL_PALETTE)), None)
            if material:
                break
    if material is None:
        name = f"{palette['name']} voxel palette" if palette and palette.get("name") else "Voxel palette"
        material = bpy.data.materials.new(name)
        material[_VOXEL_PALETTE] = json.dumps(seed)
        material.use_nodes = True
        bsdf = material.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Roughness"].default_value = .9
        image = bpy.data.images.new(name, _VOXEL_AXIS_LIMIT, 1)
        image.colorspace_settings.name = "sRGB"
        texture = material.node_tree.nodes.new("ShaderNodeTexImage")
        texture.image = image
        texture.interpolation = "Closest"
        texture.extension = "EXTEND"
        uv = material.node_tree.nodes.new("ShaderNodeUVMap")
        uv.uv_map = _VOXEL_UV
        material.node_tree.links.new(uv.outputs["UV"], texture.inputs["Vector"])
        material.node_tree.links.new(texture.outputs["Color"], bsdf.inputs["Base Color"])
    image = next(node.image for node in material.node_tree.nodes if node.type == "TEX_IMAGE")
    known = json.loads(material[_VOXEL_PALETTE])
    # Free the slots of colours no remaining voxel mesh uses, so rebuilding and
    # recolouring cannot fill the strip. Built meshes keep their slots.
    users = [obj for obj in scene.objects if obj.type == "MESH" and material in obj.data.materials[:]]
    if all(obj.get(_VOXEL_PROPERTY) for obj in users):
        used = set(colors).union(seed, *(json.loads(obj[_VOXEL_PROPERTY])["colors"] for obj in users))
        known = [color if color in used else None for color in known]
    for color in colors:
        if color not in known:
            free = known.index(None) if None in known else len(known)
            known[free:free + 1] = [color]
    if len([color for color in known if color]) > _VOXEL_AXIS_LIMIT - 1 or len(known) > _VOXEL_AXIS_LIMIT:
        raise ValueError(f"The voxel meshes in this model use over 255 colours; keep to 255 "
                         "(MagicaVoxel's limit), ideally far fewer.")
    material[_VOXEL_PALETTE] = json.dumps(known)
    pixels = [0.0] * (_VOXEL_AXIS_LIMIT * 4)
    for slot, color in enumerate(known):
        if color:
            pixels[slot * 4:slot * 4 + 4] = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)] + [1]
    image.pixels.foreach_set(pixels)
    image.update()
    image.pack()
    return material, {color: slot for slot, color in enumerate(known) if color}


def _mesh_voxels(mesh, voxels, size, shift, slots):
    """Exposed faces only, welded on the grid, then same-colour faces merged."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new(_VOXEL_UV)
    corners = {}

    def corner(key):
        vert = corners.get(key)
        if vert is None:
            vert = corners[key] = bm.verts.new(((key[0] + shift[0]) * size,
                                               (key[1] + shift[1]) * size,
                                               (key[2] + shift[2]) * size))
        return vert

    for (x, y, z), color in voxels.items():
        u = (slots[color] + .5) / _VOXEL_AXIS_LIMIT
        for (nx, ny, nz), quad in _FACES:
            if (x + nx, y + ny, z + nz) in voxels:
                continue
            face = bm.faces.new([corner((x + a, y + b, z + c)) for a, b, c in quad])
            for loop in face.loops:
                loop[uv_layer].uv = (u, .5)
    bm.normal_update()
    # Merge coplanar faces of one colour (one UV point). Shared corners stay where
    # another face still uses them, so the result has no T-junction cracks.
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(1), use_dissolve_boundaries=False,
                             verts=list(bm.verts), edges=list(bm.edges), delimit={"UV"})
    bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method="BEAUTY", ngon_method="BEAUTY")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def _encode_grid(grid, shift):
    low, high = grid.bounds
    if min(low) < -32768 or max(high) > 32767:
        raise ValueError("Voxel coordinates must stay within ±32767; move the parts nearer the origin.")
    colors = grid.colors
    index = {color: i for i, color in enumerate(colors)}
    data = b"".join(struct.pack("<hhhB", *key, index[color]) for key, color in grid.voxels.items())
    return json.dumps({"version": 1, "size": grid.size, "shift": list(shift), "colors": colors,
                       "voxels": base64.b64encode(data).decode()}, separators=(",", ":"))


def _decode_grid(text, palette=None):
    stored = json.loads(text)
    grid = CatkitVoxelGrid(stored["size"], palette)
    data = base64.b64decode(stored["voxels"])
    for offset in range(0, len(data), 7):
        x, y, z, color = struct.unpack_from("<hhhB", data, offset)
        grid.voxels[(x, y, z)] = stored["colors"][color]
    return grid, stored["shift"]


def catkit_voxels(size=1 / 16, palette=None):
    """An empty voxel grid to fill and build; one voxel is `size` metres."""
    return CatkitVoxelGrid(size, palette)


def catkit_voxels_from(obj, palette=None):
    """The grid an object was built from, to edit and build again."""
    text = obj.get(_VOXEL_PROPERTY)
    if not text:
        raise ValueError(f"{obj.name} was not built by catkit_voxels; voxelize it into a grid instead.")
    return _decode_grid(text, palette)[0]


# MagicaVoxel .vox ------------------------------------------------------------

def _default_palette():
    """MagicaVoxel's built-in palette, used when a file has no RGBA chunk."""
    colors = [(0, 0, 0, 0)]
    steps = (255, 204, 153, 102, 51, 0)
    for r in steps:
        for g in steps:
            for b in steps:
                colors.append((r, g, b, 255))
    colors = colors[:216]  # the 6x6x6 cube minus black, which comes last
    for channel in range(3):
        for value in (238, 221, 187, 170, 136, 119, 85, 68, 34, 17):
            rgb = [0, 0, 0]
            rgb[channel] = value
            colors.append((*rgb, 255))
    for value in (238, 221, 187, 170, 136, 119, 85, 68, 34, 17):
        colors.append((value, value, value, 255))
    return colors[:256]


def _read_dict(data, offset):
    count = struct.unpack_from("<i", data, offset)[0]
    offset += 4
    values = {}
    for _ in range(count):
        pair = []
        for _ in range(2):
            length = struct.unpack_from("<i", data, offset)[0]
            pair.append(data[offset + 4:offset + 4 + length].decode("utf-8", "replace"))
            offset += 4 + length
        values[pair[0]] = pair[1]
    return values, offset


def _rotation(byte):
    """MagicaVoxel's packed rotation: a signed permutation, row by row, applied
    to column vectors (ogt_vox stores the same rows as its row-vector columns)."""
    first, second = byte & 3, (byte >> 2) & 3
    third = ({0, 1, 2} - {first, second}).pop()
    rows = []
    for row, column in enumerate((first, second, third)):
        values = [0, 0, 0]
        values[column] = -1 if byte >> (4 + row) & 1 else 1
        rows.append(values)
    return rows


def catkit_read_vox(path, size=1 / 16, palette=None):
    """Read a MagicaVoxel .vox file into one grid, placing every model of its
    scene where the file's transforms put it (first frame, hidden ones skipped)."""
    with open(path, "rb") as stream:
        data = stream.read()
    if data[:4] != b"VOX " or len(data) < 20:
        raise ValueError("Not a MagicaVoxel .vox file.")
    if data[8:12] != b"MAIN":
        raise ValueError("The .vox file has no MAIN chunk.")
    offset = 20 + struct.unpack_from("<i", data, 12)[0]
    models, sizes, nodes, rgba, hidden_layers = [], [], {}, None, set()
    while offset + 12 <= len(data):
        chunk = data[offset:offset + 4]
        content, children = struct.unpack_from("<ii", data, offset + 4)
        body = offset + 12
        if chunk == b"SIZE":
            sizes.append(struct.unpack_from("<iii", data, body))
        elif chunk == b"XYZI":
            count = struct.unpack_from("<i", data, body)[0]
            models.append(data[body + 4:body + 4 + 4 * count])
        elif chunk == b"RGBA":
            # Colour index i lives in entry i - 1; index 0 means empty.
            entries = [tuple(data[body + 4 * i:body + 4 * i + 4]) for i in range(256)]
            rgba = [(0, 0, 0, 0)] + entries[:255]
        elif chunk == b"LAYR":
            layer = struct.unpack_from("<i", data, body)[0]
            if _read_dict(data, body + 4)[0].get("_hidden") == "1":
                hidden_layers.add(layer)
        elif chunk in (b"nTRN", b"nGRP", b"nSHP"):
            node_id = struct.unpack_from("<i", data, body)[0]
            attributes, at = _read_dict(data, body + 4)
            if chunk == b"nTRN":
                child, _, layer, frames = struct.unpack_from("<iiii", data, at)
                frame, _ = _read_dict(data, at + 16) if frames else ({}, at)
                if layer in hidden_layers:
                    attributes["_hidden"] = "1"
                nodes[node_id] = ("transform", attributes, child, frame)
            elif chunk == b"nGRP":
                count = struct.unpack_from("<i", data, at)[0]
                nodes[node_id] = ("group", list(struct.unpack_from(f"<{count}i", data, at + 4)))
            else:
                count = struct.unpack_from("<i", data, at)[0]
                nodes[node_id] = ("shape", [struct.unpack_from("<i", data, at + 4)[0]] if count else [])
        offset = body + content + children
    if not models:
        raise ValueError("The .vox file has no voxel models.")
    rgba = rgba or _default_palette()
    grid = CatkitVoxelGrid(size, palette)
    hex_of = {i: "#%02x%02x%02x" % rgba[i][:3] for i in range(1, 256)}

    def place(model, rotation, translation):
        sx, sy, sz = sizes[model]
        pivot = (sx // 2, sy // 2, sz // 2)
        voxels = models[model]
        for i in range(0, len(voxels), 4):
            x, y, z, color = voxels[i:i + 4]
            if not color or x >= sx or y >= sy or z >= sz:
                continue
            # Turn the voxel's centre, in doubled units to stay whole, so a
            # flipped axis keeps the voxel in place rather than one off.
            centre = (2 * (x - pivot[0]) + 1, 2 * (y - pivot[1]) + 1, 2 * (z - pivot[2]) + 1)
            world = tuple((sum(rotation[r][c] * centre[c] for c in range(3)) - 1) // 2 + translation[r]
                          for r in range(3))
            grid.voxels[world] = hex_of[color]

    def walk(node_id, rotation, translation):
        node = nodes.get(node_id)
        if node is None:
            return
        if node[0] == "transform":
            _, attributes, child, frame = node
            if attributes.get("_hidden") == "1":
                return
            local_r = _rotation(int(frame["_r"])) if "_r" in frame else [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
            local_t = [int(v) for v in frame["_t"].split()] if "_t" in frame else [0, 0, 0]
            moved = [sum(rotation[r][c] * local_t[c] for c in range(3)) + translation[r] for r in range(3)]
            turned = [[sum(rotation[r][k] * local_r[k][c] for k in range(3)) for c in range(3)]
                      for r in range(3)]
            walk(child, turned, moved)
        elif node[0] == "group":
            for child in node[1]:
                walk(child, rotation, translation)
        else:
            for model in node[1]:
                if 0 <= model < len(models):
                    place(model, rotation, translation)

    if 0 in nodes:
        walk(0, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0])
    else:
        for model in range(len(models)):
            place(model, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0])
    if not grid.voxels:
        raise ValueError("The .vox file's visible models have no voxels.")
    return grid


def _chunk(name, content=b"", children=b""):
    return name + struct.pack("<ii", len(content), len(children)) + content + children


def _string(text):
    raw = text.encode("utf-8")
    return struct.pack("<i", len(raw)) + raw


def _dict(values):
    return struct.pack("<i", len(values)) + b"".join(_string(k) + _string(v) for k, v in values.items())


def _write_vox(path, models):
    """Write (grid, voxel offset, name) models as one MagicaVoxel scene."""
    colors = []
    for grid, _, _ in models:
        colors += [color for color in grid.colors if color not in colors]
    if len(colors) > 255:
        raise ValueError("A .vox file holds at most 255 colours.")
    index = {color: i + 1 for i, color in enumerate(colors)}
    # MagicaVoxel models stop at 256 per axis; larger grids are written in blocks.
    blocks = []
    for grid, offset, name in models:
        low = grid.bounds[0]
        split = {}
        for key, color in grid.voxels.items():
            block = tuple((key[k] - low[k]) // _VOXEL_AXIS_LIMIT for k in range(3))
            split.setdefault(block, {})[key] = color
        for number, voxels in enumerate(split.values()):
            blocks.append((voxels, offset, name if len(split) == 1 else f"{name} {number + 1}"))
    body = b""
    shapes = []
    for number, (voxels, offset, name) in enumerate(blocks):
        low = [min(key[k] for key in voxels) for k in range(3)]
        size = [max(key[k] for key in voxels) - low[k] + 1 for k in range(3)]
        data = b"".join(bytes((x - low[0], y - low[1], z - low[2], index[color]))
                        for (x, y, z), color in voxels.items())
        body += _chunk(b"SIZE", struct.pack("<iii", *size))
        body += _chunk(b"XYZI", struct.pack("<i", len(voxels)) + data)
        # MagicaVoxel places a model by its centre, floor(size / 2).
        translation = [low[k] + size[k] // 2 + offset[k] for k in range(3)]
        shapes.append((number, name, translation))
    # Scene: root transform -> group -> one transform and shape per model.
    scene = _chunk(b"nTRN", struct.pack("<i", 0) + _dict({}) + struct.pack("<iiii", 1, -1, -1, 1) + _dict({}))
    scene += _chunk(b"nGRP", struct.pack("<i", 1) + _dict({}) + struct.pack("<i", len(shapes))
                    + b"".join(struct.pack("<i", 2 + 2 * i) for i in range(len(shapes))))
    for i, (model, name, translation) in enumerate(shapes):
        scene += _chunk(b"nTRN", struct.pack("<i", 2 + 2 * i) + _dict({"_name": name})
                        + struct.pack("<iiii", 3 + 2 * i, -1, 0, 1)
                        + _dict({"_t": " ".join(str(v) for v in translation)}))
        scene += _chunk(b"nSHP", struct.pack("<i", 3 + 2 * i) + _dict({})
                        + struct.pack("<ii", 1, model) + _dict({}))
    palette = b"".join(bytes((int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16), 255)) for c in colors)
    palette += bytes(4 * (256 - len(colors)))
    content = body + scene + _chunk(b"RGBA", palette)
    with open(path, "wb") as stream:
        stream.write(b"VOX " + struct.pack("<i", 200) + _chunk(b"MAIN", b"", content))


def catkit_write_scene_vox(scene, path):
    """Write the scene's voxel-built meshes as one .vox scene, each where its
    object stands (translation only, whole voxels). Returns how many were written."""
    models = []
    bpy.context.view_layer.update()
    for obj in scene.objects:
        text = obj.get(_VOXEL_PROPERTY) if obj.type == "MESH" else None
        if not text:
            continue
        grid, shift = _decode_grid(text)
        location = obj.matrix_world.translation / grid.size
        # Half-voxel centring shifts must round the same way for every model.
        offset = tuple(math.floor(location[k] + shift[k] + .5 + 1e-6) for k in range(3))
        models.append((grid, offset, obj.name))
    if models:
        sizes = {grid.size for grid, _, _ in models}
        if len(sizes) > 1:
            # Mixed voxel sizes cannot share one .vox scene; the largest model wins.
            keep = max(models, key=lambda item: item[0].count)[0].size
            models = [item for item in models if item[0].size == keep]
        _write_vox(path, models)
    return len(models)
