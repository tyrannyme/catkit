"""Convert one model between GLB and FBX, or a MagicaVoxel .vox or a glTF with
its .bin and texture files beside it to either, in a headless Blender process.
An FBX is opened again and compared with what went into it before this reports success.
A .blend converts only to a .blend, with nothing but its open scene, whole in one file.

Usage: blender --background --factory-startup --python blender_convert.py -- INPUT OUTPUT [VOXEL_SIZE]
VOXEL_SIZE is metres per voxel for a .vox input, 1/16 by default.
Prints one JSON line prefixed with CATKIT_RESULT so the caller can ignore Blender's log.
"""

import hashlib
import json
import os
import re
import sys
import bpy
import numpy
from bpy_extras import image_utils
from bpy_extras.node_shader_utils import PrincipledBSDFWrapper
from mathutils import Matrix

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender_outside.py"), encoding="utf-8") as stream:
    exec(compile(stream.read(), "blender_outside.py", "exec"))


def prepare_rig_clips(scene):
    """Ready a jointed model's clips for FBX export, returning their names.

    The glTF importer keeps each clip as a muted NLA track on the armature. When
    only armatures are animated, every track becomes a strip the FBX exporter
    writes as its own take. Strips have no influence outside their frames, and
    the scene sits before them all, so the model is exported at rest.
    """
    animated = [obj for obj in scene.objects if obj.animation_data
                and (obj.animation_data.action or obj.animation_data.nla_tracks)]
    expressions = expression_clips(scene)
    armatures = [obj for obj in scene.objects if obj.type == "ARMATURE"]
    if expressions and not animated and armatures:
        animated = armatures[:1]
    if not animated or any(obj.type != "ARMATURE" for obj in animated):
        return []
    # A clip with only expressions still needs a strip for the exporter to take.
    named = {track.name for rig in animated if rig.animation_data for track in rig.animation_data.nla_tracks}
    for clip in sorted(set(expressions) - named):
        add_still_track(animated[0], clip, expressions[clip])
    clips = []
    for rig in animated:
        rig.animation_data.action = None
        for bone in rig.pose.bones:
            bone.location = (0, 0, 0)
            bone.rotation_quaternion = (1, 0, 0, 0)
            bone.rotation_euler = (0, 0, 0)
            bone.scale = (1, 1, 1)
        for track in rig.animation_data.nla_tracks:
            track.mute = False
            for strip in track.strips:
                strip.extrapolation = "NOTHING"
                clips.append(strip.name)
    starts = [strip.frame_start for rig in animated for track in rig.animation_data.nla_tracks
              for strip in track.strips]
    scene.frame_set(int(min(starts)) - 100)
    follow_expressions(animated, expressions)
    return sorted(clips)


def expression_clips(scene):
    """Each clip's shape key curves, by clip: {clip: [(key block, curve)]}. Their tracks stay muted."""
    from bpy_extras import anim_utils

    clips = {}
    for obj in scene.objects:
        keys = obj.data.shape_keys if obj.type == "MESH" else None
        if not keys or not keys.animation_data:
            continue
        keys.animation_data.action = None
        for track in keys.animation_data.nla_tracks:
            track.mute = True
            for strip in track.strips:
                bag = anim_utils.action_get_channelbag_for_slot(strip.action, strip.action_slot)
                for curve in bag.fcurves if bag else []:
                    name = curve.data_path.partition('["')[2].rpartition('"]')[0]
                    if name in keys.key_blocks:
                        clips.setdefault(track.name, []).append((keys.key_blocks[name], curve))
    return clips


def add_still_track(rig, clip, curves):
    """A strip that keeps the rig at rest for as long as the clip's expressions run."""
    animation = rig.animation_data_create()
    action = bpy.data.actions.new(clip)
    animation.action = action
    bone = rig.pose.bones[0]
    end = max(curve.range()[1] for _, curve in curves)
    for frame in (0, end):
        bone.keyframe_insert("location", frame=frame)
    slot = animation.action_slot
    animation.action = None
    track = animation.nla_tracks.new()
    track.name = clip
    strip = track.strips.new(clip, 0, action)
    strip.action_slot = slot
    strip.name = clip


def follow_expressions(rigs, expressions):
    """Shape keys follow the take being written.

    The FBX exporter writes one take per object's strip, with only that strip unmuted,
    and has no notion of strips on shape keys: it reads each key's current value at each
    frame. So the handler sets those values from the clip whose strip is unmuted."""
    blocks = {block for curves in expressions.values() for block, _ in curves}

    def follow(scene, _depsgraph=None):
        for block in blocks:
            block.value = 0
        for rig in rigs:
            for track in rig.animation_data.nla_tracks:
                if track.strips and not track.mute and not track.strips[0].mute:
                    for block, curve in expressions.get(track.name, []):
                        block.value = curve.evaluate(scene.frame_current)

    if blocks:
        bpy.app.handlers.frame_change_post.append(follow)


def restore_skinned_names(source, scene):
    """Skinned meshes with animated expressions come back from a GLB under other names."""
    clips = {}
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender_clips.py"),
              encoding="utf-8") as stream:
        exec(compile(stream.read(), "blender_clips.py", "exec"), clips)
    clips["catkit_restore_skinned_names"](source, scene)


def import_vox(source, size):
    """Build a .vox file as one voxel mesh standing on the origin, returning its facts."""
    voxels = {}
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender_voxels.py"),
              encoding="utf-8") as stream:
        exec(compile(stream.read(), "blender_voxels.py", "exec"), voxels)
    grid = voxels["catkit_read_vox"](source, size)
    grid.build(os.path.splitext(os.path.basename(source))[0] or "Voxels", origin="bottom")
    low, high = grid.bounds
    return {"count": grid.count, "size": [h - l + 1 for l, h in zip(low, high)],
            "colors": len(grid.colors)}


def copy_scene(source, output):
    """Write the open scene of a .blend, with what it links and the textures, as one file."""
    bpy.ops.wm.open_mainfile(filepath=source, load_ui=False, use_scripts=False)
    folder = os.path.dirname(os.path.abspath(source))
    catkit_refuse_outside_files(folder)
    outside = catkit_drop_outside_images(folder)
    scene = bpy.context.scene
    if not any(item.type == "MESH" for item in scene.objects):
        raise RuntimeError(f"The open scene, {scene.name}, has no meshes.")
    for block in bpy.data.user_map():
        if block.library:
            block.make_local()
    missing = pack_images(outside)
    catkit_forget_folders(scene)
    bpy.data.libraries.write(output, {scene}, fake_user=True)
    if not os.path.isfile(output):
        raise RuntimeError("Blender could not write the scene.")
    return {"missingTextures": missing}


def load_pictures_beside(source):
    """Let an FBX load only pictures in its own folder or below, or embedded in it.

    It names each by the path it had on the computer it was made on. Returns the list that
    the names of pictures elsewhere are added to."""
    folder, outside = os.path.dirname(os.path.abspath(source)), []
    load = image_utils.load_image

    def load_beside(path, **options):
        name = path.replace("\\", "/").rpartition("/")[2]
        for found in (os.path.join(folder, path), os.path.join(folder, name)):
            if catkit_beside(found, folder) and os.path.isfile(found):
                return load(found, **options)
        if not catkit_beside(os.path.join(folder, path), folder):
            outside.append(name)
        image = bpy.data.images.new(name, 128, 128)
        image.filepath = os.path.join(folder, name)
        image.source = "FILE"
        return image

    image_utils.load_image = load_beside
    return outside


def pack_images(outside=()):
    """Pack every image in use, returning those Blender can't find rather than losing them silently.

    `outside` names the ones left out because their path leads out of the model's folder."""
    missing = []
    for image in bpy.data.images:
        if image.type != "IMAGE" or not image.users or image.packed_file:
            continue
        if image.source == "GENERATED":
            continue
        if os.path.isfile(bpy.path.abspath(image.filepath)):
            image.pack()
        else:
            name = os.path.basename(image.filepath) or image.name
            missing.append(f"{name} (outside the model's folder)" if name in outside else name)
    return sorted(missing)


# The textures an FBX material has a place for, by the name Blender's wrapper gives them.
FBX_TEXTURES = {"colour": "base_color_texture", "alpha": "alpha_texture",
                "glow": "emission_color_texture", "normal": "normalmap_texture"}
COLOUR_LAYERS = {"VERTEX_COLOR", "ATTRIBUTE"}


def texture_behind(socket):
    """The image node that feeds a socket, its output and the factor it is multiplied with on the way.
    None for the node when only vertex colours or plain values do, and None for another setup.

    Blender's FBX exporter sees only an image linked straight to the shader, while the glTF
    importer puts colour factors, vertex colours and alpha cutoffs between the two."""
    factor = [1.0, 1.0, 1.0]
    while socket.is_linked:
        link = socket.links[0]
        node = link.from_node
        if node.type == "TEX_IMAGE":
            return (node, link.from_socket, factor) if node.image else None
        if node.type in COLOUR_LAYERS:
            return None, None, factor
        inputs = [item for item in node.inputs if item.enabled]
        if node.type == "NORMAL_MAP":
            socket = node.inputs["Color"]
            continue
        if node.type not in {"MIX", "MIX_RGB", "MATH"}:
            return None
        multiplies = getattr(node, "blend_type", getattr(node, "operation", "")) == "MULTIPLY"
        for item in inputs:
            if multiplies and not item.is_linked and item.name not in {"Factor", "Fac"}:
                value = item.default_value
                value = [value] * 3 if isinstance(value, float) else value[:3]
                factor = [a * b for a, b in zip(factor, value)]
        # Vertex colours stay a layer of the mesh; only the other branch leads to an image.
        socket = next((item for item in inputs if item.is_linked
                       and item.links[0].from_node.type not in COLOUR_LAYERS),
                      next((item for item in inputs if item.is_linked), None))
        if socket is None:
            return None, None, factor
    return None


def multiplied(image, colour, alpha):
    """A copy of an image with the factors FBX has no place for in its pixels."""
    pixels = numpy.empty(len(image.pixels), dtype=numpy.float32)
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(-1, 4)
    rgb = pixels[:, :3]
    if image.colorspace_settings.name == "sRGB" and not image.is_float:
        linear = numpy.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4) * colour
        rgb = numpy.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)
    else:
        rgb = rgb * colour
    pixels[:, :3] = numpy.clip(rgb, 0, 1)
    pixels[:, 3] *= alpha
    made = bpy.data.images.new(image.name, *image.size, alpha=True)
    made.colorspace_settings.name = image.colorspace_settings.name
    made.pixels.foreach_set(pixels.ravel())
    made.pack()
    return made


def ready_textures():
    """Link each material's images straight to its shader, under file names of their own.

    Returns the maps an FBX material has no place for, by material."""
    materials = {slot.material for item in bpy.context.view_layer.objects for slot in item.material_slots
                 if slot.material and slot.material.node_tree}
    left_out, copies = [], {}
    for material in sorted(materials, key=lambda item: item.name):
        nodes, links = material.node_tree.nodes, material.node_tree.links
        shader = next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None)
        if shader is None:
            # An unlit material: its colour goes to a plain one.
            background = next((node for node in nodes if node.type == "BACKGROUND"), None)
            output = next((node for node in nodes if node.type == "OUTPUT_MATERIAL"), None)
            if background is None or output is None:
                continue
            shader = nodes.new("ShaderNodeBsdfPrincipled")
            source, target = background.inputs["Color"], shader.inputs["Base Color"]
            target.default_value = source.default_value
            if source.is_linked:
                links.new(source.links[0].from_socket, target)
            links.new(shader.outputs["BSDF"], output.inputs["Surface"])
        colour, alpha = (texture_behind(shader.inputs[name]) for name in ("Base Color", "Alpha"))
        for name in ("Base Color", "Alpha", "Emission Color"):
            found = texture_behind(shader.inputs[name])
            if found is None:
                continue
            node, output, factor = found
            if node is None:
                # The mesh's colour layer, which an FBX keeps on the mesh, times a plain colour.
                if shader.inputs[name].is_linked:
                    links.remove(shader.inputs[name].links[0])
                    shader.inputs[name].default_value = factor[0] if name == "Alpha" else (*factor, 1)
                continue
            opacity = alpha[2][0] if alpha and name != "Emission Color" else 1.0
            tint = factor if name == "Emission Color" else colour[2] if colour else [1.0] * 3
            key = (node.image.name, tuple(round(value, 4) for value in (*tint, opacity)))
            if key[1] != (1.0,) * 4:
                direct = nodes.new("ShaderNodeTexImage")
                direct.extension = node.extension
                if node.inputs["Vector"].is_linked:
                    links.new(node.inputs["Vector"].links[0].from_socket, direct.inputs["Vector"])
                if key not in copies:
                    copies[key] = multiplied(node.image, tint, opacity)
                direct.image = copies[key]
                output = direct.outputs[output.name]
            links.new(output, shader.inputs[name])
        carried = {"Base Color", "Alpha", "Emission Color", "Normal"}
        lost = sorted(item.name for item in shader.inputs if item.is_linked
                      and (item.name not in carried or texture_behind(item) is None))
        if lost:
            left_out.append(f"{material.name}: {', '.join(lost)}")
    name_image_files()
    return left_out


def texture_places(material):
    """Where each texture of a material takes its UVs: {input: (UV map or None for the first, matrix)}."""
    shader = next((node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None) \
        if material and material.node_tree else None
    places = {}
    for name in ("Base Color", "Emission Color", "Alpha", "Normal") if shader else ():
        node = (texture_behind(shader.inputs[name]) or [None])[0]
        if node is None:
            continue
        layer, matrix, vector = None, Matrix(), node.inputs["Vector"]
        while vector.is_linked:
            source = vector.links[0].from_node
            if source.type == "UVMAP":
                layer = source.uv_map or None
            if source.type != "MAPPING":
                break
            inputs = source.inputs
            matrix = matrix @ Matrix.LocRotScale(
                inputs["Location"].default_value, inputs["Rotation"].default_value, inputs["Scale"].default_value)
            vector = inputs["Vector"]
        places[name] = (layer, matrix)
    return places


def shown_uvs(item):
    """The UVs a mesh's textures are drawn with, corner by corner: each face uses its material's own."""
    mesh = item.data
    if not mesh.uv_layers or not mesh.polygons:
        return None
    maps = {}
    for layer in mesh.uv_layers:
        maps[layer.name] = numpy.empty(len(mesh.loops) * 2, dtype=numpy.float32)
        layer.uv.foreach_get("vector", maps[layer.name])
    first = mesh.uv_layers[0].name
    faces, sizes = (numpy.empty(len(mesh.polygons), dtype=numpy.int32) for _ in range(2))
    mesh.polygons.foreach_get("material_index", faces)
    mesh.polygons.foreach_get("loop_total", sizes)
    corners = numpy.repeat(faces, sizes)
    shown = maps[first].reshape(-1, 2).copy()
    for index, slot in enumerate(item.material_slots):
        layer, matrix = next(iter(texture_places(slot.material).values()), (None, Matrix()))
        own = corners == index
        uvs = maps.get(layer, maps[first]).reshape(-1, 2)[own]
        turn = numpy.array(matrix)
        shown[own] = uvs @ turn[:2, :2].T + turn[:2, 3]
    return shown


def use_first_uv_map():
    """Give every mesh the UVs its textures use as its first UV map, the one an FBX's textures are read with.

    Blender writes neither a texture's UV map nor, for most programs, its offset and scale.
    Returns the textures that need other UVs than their material's colour, by material."""
    left_out, done = [], set()
    items = [item for item in bpy.context.view_layer.objects if item.type == "MESH"]
    for item in items:
        mesh = item.data
        if mesh.name in done or not mesh.uv_layers:
            continue
        done.add(mesh.name)
        shown = shown_uvs(item)
        if shown is None:
            continue
        maps = []
        for layer in mesh.uv_layers:
            uvs = numpy.empty(len(mesh.loops) * 2, dtype=numpy.float32)
            layer.uv.foreach_get("vector", uvs)
            maps.append((layer.name, uvs))
        if numpy.array_equal(maps[0][1], shown.ravel()):
            continue
        # The others stay behind it, such as a map for baked light. A mesh holds eight.
        others = [entry for entry in maps if not numpy.array_equal(entry[1], shown.ravel())][:7]
        while mesh.uv_layers:
            mesh.uv_layers.remove(mesh.uv_layers[0])
        for name, uvs in [("Textures", shown.ravel()), *others]:
            mesh.uv_layers.new(name=name, do_init=False).uv.foreach_set("vector", uvs)
        mesh.uv_layers[0].active_render = True
    for material in sorted({slot.material for item in items for slot in item.material_slots
                            if slot.material and slot.material.node_tree}, key=lambda entry: entry.name):
        places, links = texture_places(material), material.node_tree.links
        shader = next((node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
        others = [name for name, place in places.items() if place != next(iter(places.values()))]
        nodes = [texture_behind(shader.inputs[name])[0] for name in places]
        for name in others:
            links.remove(shader.inputs[name].links[0])
        if others:
            left_out.append(f"{material.name}: {', '.join(others)}, on other UVs than its colour")
        for node in nodes:
            for link in list(node.inputs["Vector"].links):
                links.remove(link)
    return left_out


def name_image_files():
    """Give every image a file name no other has.

    An FBX names each embedded texture by its file, and programs keep one picture per name.
    Images from a GLB have no file, so they would all get the same name."""
    endings = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp", "TARGA": ".tga", "BMP": ".bmp",
               "TIFF": ".tif", "OPEN_EXR": ".exr", "HDR": ".hdr"}
    used = {os.path.basename(image.filepath).lower() for image in bpy.data.images
            if image.type == "IMAGE" and not image.packed_file}
    for image in bpy.data.images:
        if image.type != "IMAGE" or not image.packed_file:
            continue
        ending = endings.get(image.file_format, ".png")
        stem = re.sub(r"[^\w .()-]+", "_", image.name).strip(" .") or "Texture"
        if stem.lower().endswith((ending, ".jpeg")):
            stem = stem.rpartition(".")[0]
        stem, name, again = stem[:80], stem[:80] + ending, 2
        while name.lower() in used:
            name, again = f"{stem} {again}{ending}", again + 1
        used.add(name.lower())
        image.filepath = "//" + name


def write_names_only():
    """Keep the folder an FBX is written to out of it: its path can hold the name of who made it.

    The pictures are inside the file, under names of their own, so nothing needs the path."""
    from io_scene_fbx import export_fbx_bin

    paths = getattr(export_fbx_bin, "_gen_vid_path", None)
    if paths:
        export_fbx_bin._gen_vid_path = lambda *given: (os.path.basename(paths(*given)[1]),) * 2


def described():
    """What an FBX must keep of the open scene, to compare before and after."""
    objects = {}
    low, high = [float("inf")] * 3, [float("-inf")] * 3
    bpy.context.view_layer.update()
    for item in bpy.context.view_layer.objects:
        if item.type not in {"EMPTY", "MESH", "ARMATURE"}:
            continue
        objects[item.name] = facts = {}
        if item.type == "EMPTY" and item.name.startswith("socket_"):
            facts["mount"] = item.matrix_world.copy()
        if item.type == "ARMATURE":
            facts["bones"] = sorted(bone.name for bone in item.data.bones)
        if item.type != "MESH":
            continue
        item.data.calc_loop_triangles()
        facts["triangles"] = len(item.data.loop_triangles)
        facts["UV maps"] = len(item.data.uv_layers)
        facts["colour layers"] = len(item.data.color_attributes)
        facts["shape keys"] = sorted(key.name for key in item.data.shape_keys.key_blocks[1:]) \
            if item.data.shape_keys else []
        facts["materials"] = sorted({slot.material.name for slot in item.material_slots if slot.material})
        for vertex in item.data.vertices:
            for axis, value in enumerate(item.matrix_world @ vertex.co):
                low[axis], high[axis] = min(low[axis], value), max(high[axis], value)
    materials = {}
    for name in {name for facts in objects.values() for name in facts.get("materials", [])}:
        shader = PrincipledBSDFWrapper(bpy.data.materials[name], is_readonly=True)
        textures = {kind: getattr(shader, field, None) for kind, field in FBX_TEXTURES.items()}
        materials[name] = {
            kind: hashlib.sha256(texture.image.packed_file.data).hexdigest()
            for kind, texture in textures.items()
            if texture and texture.image and texture.image.packed_file}
    return {"objects": objects, "materials": materials, "low": low, "high": high}


def written_clips(path):
    """The names of an FBX's takes, as the file has them."""
    from io_scene_fbx import parse_fbx

    root, _version = parse_fbx.parse(path)
    objects = next((item for item in root.elems if item.id == b"Objects"), None)
    return sorted(item.props[1].split(b"\x00")[0].decode() for item in (objects.elems if objects else [])
                  if item.id == b"AnimationStack")


def compare_fbx(path, before, clips):
    """Open the FBX that was just written and stop at the first ways it differs from the model."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # Clips would pose the model; their names are read from the file itself.
    bpy.ops.import_scene.fbx(filepath=path, use_image_search=False, use_anim=False)
    after = described()
    wrong = []
    for name, facts in before["objects"].items():
        found = after["objects"].get(name)
        if found is None:
            wrong.append(f"{name} is missing")
            continue
        if "mount" in facts:
            mount = found.get("mount")
            if mount is None or not numpy.allclose(facts["mount"], mount, rtol=0, atol=0.0001):
                wrong.append(f"{name} changed transform")
            continue
        wrong += [f"{name} has other {kind}: {found.get(kind)} instead of {value}"
                  for kind, value in facts.items() if found.get(kind) != value]
    for name, textures in before["materials"].items():
        found = after["materials"].get(name, {})
        wrong += [f"{name} has {'another' if kind in found else 'no'} {kind} texture"
                  for kind, image in textures.items() if found.get(kind) != image]
    for name, uvs in before["shown"].items():
        item = bpy.data.objects.get(name)
        found = shown_uvs(item) if uvs is not None and item and item.type == "MESH" else uvs
        if uvs is not None and (found is None or found.shape != uvs.shape
                                or not numpy.allclose(found, uvs, rtol=1e-4, atol=1e-4)):
            wrong.append(f"{name} has its textures in another place")
    size = max(high - low for low, high in zip(before["low"], before["high"]))
    if any(abs(a - b) > max(size, 0.01) * 1e-3
           for side in ("low", "high") for a, b in zip(before[side], after[side])):
        wrong.append("its size or position changed")
    lost = sorted(set(clips) - set(written_clips(path)))
    if lost:
        wrong.append(f"it has no clip {', '.join(lost)}")
    if wrong:
        more = f", and {len(wrong) - 6} more" if len(wrong) > 6 else ""
        raise RuntimeError(f"The FBX came out different from the model: {'; '.join(wrong[:6])}{more}.")


def convert(arguments):
    source, output = arguments[:2]
    voxel_size = float(arguments[2]) if len(arguments) > 2 else 1 / 16
    source_kind = os.path.splitext(source)[1].lower()
    output_kind = os.path.splitext(output)[1].lower()
    if source_kind == ".blend" and output_kind == ".blend":
        return copy_scene(source, output)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0

    voxels, outside = None, []
    if source_kind == ".vox":
        voxels = import_vox(source, voxel_size)
        imported = {"FINISHED"}
    elif source_kind == ".fbx":
        outside = load_pictures_beside(source)
        imported = bpy.ops.import_scene.fbx(filepath=source, use_image_search=False)
    elif source_kind in (".glb", ".gltf"):
        # A .gltf finds its .bin and textures beside it by the uris it holds.
        imported = bpy.ops.import_scene.gltf(filepath=source, disable_bone_shape=True)
    else:
        raise RuntimeError(f"Unsupported input format: {source_kind}")
    if "FINISHED" not in imported:
        raise RuntimeError("Blender could not import the model.")
    if not any(item.type == "MESH" for item in scene.objects):
        raise RuntimeError("The model contains no meshes.")
    if source_kind in (".glb", ".gltf"):
        restore_skinned_names(source, scene)

    missing = pack_images(outside)

    clips, left_out = [], []
    if output_kind == ".fbx":
        clips = prepare_rig_clips(scene)
        left_out = ready_textures()
        shown = {item.name: shown_uvs(item) for item in bpy.context.view_layer.objects if item.type == "MESH"}
        left_out += use_first_uv_map()
        # FBX changes the world axes but keeps Blender-local axes on empties.
        # Make a socket's +Y up and +Z out in the importing engine too.
        for item in scene.objects:
            if item.type == "EMPTY" and item.name.startswith("socket_"):
                item.matrix_basis = item.matrix_basis @ Matrix.Rotation(numpy.pi / 2, 4, "X")
        before = {**described(), "shown": shown}

    if output_kind == ".glb":
        exported = bpy.ops.export_scene.gltf(
            filepath=output, export_format="GLB", use_active_scene=True,
            export_cameras=False, export_lights=False, export_yup=True,
        )
    elif output_kind == ".fbx":
        # Unity/Unreal-friendly defaults: Y-up, -Z forward, unit scale baked in, embedded images.
        exported = bpy.ops.export_scene.fbx(
            filepath=output, use_selection=False, object_types={"EMPTY", "MESH", "ARMATURE"},
            apply_scale_options="FBX_SCALE_ALL", axis_forward="-Z", axis_up="Y",
            path_mode="COPY", embed_textures=True, add_leaf_bones=False,
            bake_anim=bool(bpy.data.actions),
            # One take per clip, named by the clip, rather than "Rig|walk" per action.
            **({"bake_anim_use_nla_strips": True, "bake_anim_use_all_actions": False} if clips else {}),
        )
    else:
        raise RuntimeError(f"Unsupported output format: {output_kind}")
    if "FINISHED" not in exported or not os.path.isfile(output):
        raise RuntimeError("Blender could not export the model.")
    if output_kind == ".fbx":
        compare_fbx(output, before, clips)
    return {"missingTextures": missing, "clips": clips, "leftOut": left_out,
            **({"voxels": voxels} if voxels else {})}


def main():
    arguments = sys.argv[sys.argv.index("--") + 1:]
    if arguments[0] != "--fbx-batch":
        if arguments[1].lower().endswith(".fbx"):
            write_names_only()
        return convert(arguments)

    # Keep the per-model results out of Blender's log, which may be truncated.
    write_names_only()
    with open(arguments[1], encoding="utf-8") as stream:
        pairs = json.load(stream)
    results = []
    for pair in pairs:
        try:
            results.append({"clips": convert(pair)["clips"]})
        except Exception as error:
            results.append({"error": str(error)})
    with open(arguments[2], "w", encoding="utf-8") as stream:
        json.dump(results, stream)
    return {}


try:
    result = {"ok": True, **main()}
except Exception as error:  # Report every failure as a readable message.
    result = {"ok": False, "error": str(error)}
print("CATKIT_RESULT " + json.dumps({**result, "blender": bpy.app.version_string}), flush=True)
sys.exit(0 if result["ok"] else 1)
