"""Poly Haven (CC0) PBR textures as Principled materials for CatKit jobs.

polyhaven_download (an agent tool) fetches a texture into CatKit's cache first; this module
only reads that cache, so a job never touches the network. catkit_polyhaven_material builds
one material from the downloaded maps with the glTF conventions, so it survives GLB export:
colour as sRGB, data maps as Non-Color, an OpenGL normal map, and the packed
AO (R) / roughness (G) / metal (B) map wired the way Blender's exporter reads it.
"""

import json
import os

import bpy
import numpy as np


_POLYHAVEN = {"root": None, "used": {}, "materials": {}}


def catkit_polyhaven_begin(root):
    """Start a job: remember where downloads live and forget the last job's materials."""
    _POLYHAVEN.update(root=root, used={}, materials={})


def catkit_polyhaven_used():
    """The Poly Haven assets the job's materials came from, for the revision's provenance."""
    return list(_POLYHAVEN["used"].values())


def _polyhaven_folder(asset_id, resolution):
    root = _POLYHAVEN["root"]
    textures = os.path.join(root, "textures", asset_id) if root else None
    if not textures or not os.path.isdir(textures):
        raise ValueError(
            f"Poly Haven texture {asset_id!r} is not downloaded. "
            "Call the polyhaven_download tool for it first (search finds ids with polyhaven_search).")
    have = sorted((name for name in os.listdir(textures)
                   if os.path.exists(os.path.join(textures, name, "asset.json"))),
                  key=lambda name: int(name.rstrip("k")))
    if not have:
        raise ValueError(f"Poly Haven texture {asset_id!r} has no complete download; call polyhaven_download again.")
    if resolution is None:
        if len(have) > 1:
            raise ValueError(f"{asset_id!r} is downloaded at {', '.join(have)}; pass resolution= to choose.")
        resolution = have[0]
    elif resolution not in have:
        raise ValueError(f"{asset_id!r} is downloaded at {', '.join(have)}, not {resolution}.")
    return os.path.join(textures, resolution), resolution


def _polyhaven_image(folder, asset_id, key, name, colorspace, flip_green=False, size=None):
    image = bpy.data.images.load(os.path.join(folder, name), check_existing=False)
    image.name = f"{asset_id} {key}"
    image.colorspace_settings.name = colorspace
    if flip_green:
        # DirectX normal maps point green down; glTF and Blender want OpenGL.
        pixels = np.empty(len(image.pixels), dtype=np.float32)
        image.pixels.foreach_get(pixels)
        pixels[1::4] = 1 - pixels[1::4]
        image.pixels.foreach_set(pixels)
        image.file_format = "PNG"
    width, height = image.size
    if size and max(width, height) > size:
        # Poly Haven's smallest download is 1k; small props shrink it here. Packed, Blender
        # stores the shrunk pixels as PNG, but the glTF exporter goes by the .jpg file path
        # and writes JPEG, so the GLB stays small.
        scale = size / max(width, height)
        image.scale(max(1, round(width * scale)), max(1, round(height * scale)))
        if key == "normal":
            # Averaged normals are shorter than one; renormalize so the shrunk map stays as bumpy.
            pixels = np.empty(len(image.pixels), dtype=np.float32)
            image.pixels.foreach_get(pixels)
            texels = pixels.reshape(-1, 4)
            vectors = texels[:, :3] * 2 - 1
            vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-6)
            texels[:, :3] = vectors * 0.5 + 0.5
            image.pixels.foreach_set(pixels)
    # Packed, the maps travel with the revision's .blend and need no cache later.
    image.pack()
    return image


def _polyhaven_occlusion_group():
    """The glTF Material Output group: its Occlusion input is what the exporter reads for AO."""
    group = bpy.data.node_groups.get("glTF Material Output")
    if group is None:
        group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return group


def catkit_polyhaven_material(asset_id, tile=None, resolution=None, normal_strength=1.0,
                              uv_map="CatKitDetail", size=None):
    """A Principled material from a downloaded Poly Haven texture, tiling in metres.

    `tile` is how many metres one repeat covers on a mesh with catkit_detail_uvs. It defaults
    to the scan's real-world size (usually 1-2 m); a bigger tile spreads the pattern over more
    surface, which is how to match a game's viewing distance. `resolution` picks among the
    downloaded sizes; it may be left out while only one is downloaded. `size` shrinks the maps
    to at most that many pixels across, such as 512 or 256 for a small prop, since Poly Haven's
    smallest download is 1k. The same arguments return the same material.
    """
    if size is not None and not (isinstance(size, int) and 64 <= size <= 4096):
        raise ValueError("size is the largest map side in pixels, 64 to 4096, such as 512.")
    folder, resolution = _polyhaven_folder(asset_id, resolution)
    with open(os.path.join(folder, "asset.json"), encoding="utf-8") as stream:
        meta = json.load(stream)
    if tile is None:
        if not meta.get("sizeMeters"):
            raise ValueError(f"{asset_id!r} has no known real-world size; pass tile= in metres per repeat.")
        tile = float(meta["sizeMeters"][0])
    tile = float(tile)
    if not 0.01 <= tile <= 100:
        raise ValueError("tile is metres per repeat, between 0.01 and 100.")
    key = (asset_id, resolution, round(tile, 4), normal_strength, uv_map, size)
    if key in _POLYHAVEN["materials"]:
        return _POLYHAVEN["materials"][key]

    maps = meta["maps"]
    material = bpy.data.materials.new(f"{asset_id}")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes["Principled BSDF"]
    coords = nodes.new("ShaderNodeUVMap")
    coords.uv_map = uv_map
    mapping = nodes.new("ShaderNodeMapping")
    mapping.vector_type = "POINT"
    # A scale of exactly 1 isn't exported, and the pack rules know a tiling surface by it.
    repeats = 1 / tile if tile != 1 else 1.0001
    mapping.inputs["Scale"].default_value = (repeats, repeats, 1)
    links.new(coords.outputs["UV"], mapping.inputs["Vector"])

    def texture(map_key, colorspace, flip_green=False):
        node = nodes.new("ShaderNodeTexImage")
        node.image = _polyhaven_image(folder, asset_id, map_key, maps[map_key], colorspace, flip_green, size)
        links.new(mapping.outputs["Vector"], node.inputs["Vector"])
        return node

    diffuse = texture("diffuse", "sRGB")
    links.new(diffuse.outputs["Color"], shader.inputs["Base Color"])
    normal = nodes.new("ShaderNodeNormalMap")
    normal.uv_map = uv_map
    normal.inputs["Strength"].default_value = normal_strength
    links.new(texture("normal", "Non-Color", flip_green=meta.get("normalFormat") == "dx").outputs["Color"],
              normal.inputs["Color"])
    links.new(normal.outputs["Normal"], shader.inputs["Normal"])

    splits = {}

    def channel(node, name):
        # One Separate Color per image: the exporter warns when it finds a texture twice.
        if node not in splits:
            splits[node] = nodes.new("ShaderNodeSeparateColor")
            splits[node].mode = "RGB"
            links.new(node.outputs["Color"], splits[node].inputs["Color"])
        return splits[node].outputs[name]

    occlusion = nodes.new("ShaderNodeGroup")
    occlusion.node_tree = _polyhaven_occlusion_group()
    if "arm" in maps:
        # AO, roughness and metal share one image: R, G and B, as glTF packs them. The exporter
        # logs "More than one shader node tex image" for roughness plus metal from one image;
        # it finds the same node twice, and the GLB holds one shared texture regardless.
        packed = texture("arm", "Non-Color")
        links.new(channel(packed, "Red"), occlusion.inputs["Occlusion"])
        links.new(channel(packed, "Green"), shader.inputs["Roughness"])
        links.new(channel(packed, "Blue"), shader.inputs["Metallic"])
    else:
        links.new(channel(texture("rough", "Non-Color"), "Red"), shader.inputs["Roughness"])
        if "ao" in maps:
            links.new(channel(texture("ao", "Non-Color"), "Red"), occlusion.inputs["Occlusion"])
        if "metal" in maps:
            links.new(channel(texture("metal", "Non-Color"), "Red"), shader.inputs["Metallic"])

    _POLYHAVEN["used"][asset_id] = {
        key: meta[key] for key in ("id", "name", "type", "url", "authors", "license", "resolution")}
    if size:
        # What the maps ended up as: a size above the download's leaves them as downloaded.
        _POLYHAVEN["used"][asset_id]["resolution"] = f"{max(diffuse.image.size)}px"
    _POLYHAVEN["materials"][key] = material
    return material
