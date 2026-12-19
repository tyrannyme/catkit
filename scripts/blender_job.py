"""Execute a CatKit job in a disposable scene (not a Python security sandbox)."""

import contextlib
import importlib.abc
import importlib.util
import io
import json
import linecache
import os
import sys
import traceback
import bpy


class _CatkitPackModules(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Serves the pack's script modules to `import` for one job. Each module gets the
    globals asset code gets (bpy, catkit_scene, the catkit_* helpers), so code moves
    between a model script and a module unchanged."""

    catkit_pack_modules = True

    def __init__(self, sources, namespace):
        self.sources = sources
        self.namespace = {key: value for key, value in namespace.items() if not key.startswith("__")}
        self.used = []

    def find_spec(self, name, path=None, target=None):
        if name not in self.sources:
            return None
        return importlib.util.spec_from_loader(name, self, origin=catkit_module_file(name))

    def create_module(self, spec):
        return None

    def get_source(self, name):
        return self.sources.get(name)

    def exec_module(self, module):
        name = module.__name__
        if name not in self.used:
            self.used.append(name)
        module.__dict__.update(self.namespace)
        module.__catkit_pack_module__ = True
        # A file name and cached lines let inspect.getsource read a module and its
        # functions, as agents try to; without them Python calls it a built-in module.
        source, file = self.sources[name], catkit_module_file(name)
        module.__file__ = file
        linecache.cache[file] = (len(source), None, source.splitlines(True), file)
        exec(compile(source, file, "exec"), module.__dict__)


def catkit_module_file(name):
    return f"<pack module {name}>"


def catkit_forget_pack_modules(names):
    """Blender's Python outlives the job, so drop our finder and modules: the next
    job imports the pack's current sources fresh."""
    sys.meta_path[:] = [finder for finder in sys.meta_path if not getattr(finder, "catkit_pack_modules", False)]
    for name in names:
        if getattr(sys.modules.get(name), "__catkit_pack_module__", False):
            del sys.modules[name]


def catkit_serve_pack_modules(sources, namespace):
    """Returns the installed finder and the module names Python or Blender already own."""
    catkit_forget_pack_modules(sources)
    hidden = [name for name in sources if name in sys.modules or importlib.util.find_spec(name) is not None]
    finder = _CatkitPackModules({name: source for name, source in sources.items() if name not in hidden}, namespace)
    sys.meta_path.insert(0, finder)
    return finder, hidden


def catkit_printed_tail(text, limit):
    """The end of what the asset code printed, saying how much was dropped before it."""
    if len(text) <= limit:
        return text
    return (f"[CatKit dropped the first {len(text) - limit:,} of {len(text):,} printed characters; "
            f"the last {limit:,} follow.]\n" + text[-limit:])


def catkit_locate_error(error, files, notes, printed=""):
    """Blender MCP reports only str(error), so name the authored lines that raised it and
    keep the end of what the script printed first. Returns the error to raise."""
    if isinstance(error, SyntaxError):
        return error
    where = []
    for frame in traceback.extract_tb(error.__traceback__):
        if frame.filename not in files:
            continue
        lines = files[frame.filename].splitlines()
        text = lines[frame.lineno - 1].strip() if frame.lineno and frame.lineno <= len(lines) else ""
        place = f"{frame.filename[1:-1]} line {frame.lineno}: {text[:120]}"
        # A comprehension has a frame of its own on the same line.
        if place not in where[-1:]:
            where.append(place)
    suffix = (" (at " + " > ".join(where[-3:]) + ")" if where else "") + "".join(" " + note for note in notes)
    if printed:
        suffix += "\n--- printed before the error ---\n" + catkit_printed_tail(printed, 2000)
    if not suffix:
        return error
    # An error that prints as its one string keeps its type and reads as before.
    if len(error.args) == 1 and isinstance(error.args[0], str) and str(error) == error.args[0]:
        error.args = (error.args[0] + suffix,)
        return error
    # A bare assert, StopIteration, KeyError's quoted key or OSError(errno, text) would
    # lose or garble the suffix, so a new error carries their type, message and lines.
    detail = str(error)
    located = RuntimeError((f"{type(error).__name__}: {detail}" if detail else type(error).__name__) + suffix)
    # The headless server shows this message without RuntimeError's name.
    located.catkit_located = True
    return located


def run_catkit_job(config):
    window = bpy.context.window
    if window is None:
        raise RuntimeError("Blender needs an active window context to run a CatKit job.")
    original_scene = window.scene
    original_layer = window.view_layer
    original_active = original_layer.objects.active
    original_selected = list(bpy.context.selected_objects)
    original_mode = original_active.mode if original_active else "OBJECT"
    # Remove only data created by this job, never the user's existing datablocks.
    data_names = (
        "objects", "scenes", "collections", "meshes", "curves", "armatures",
        "cameras", "lights", "materials", "textures", "images", "worlds", "actions",
        "node_groups", "lattices", "fonts",
    )
    existing = {name: set(getattr(bpy.data, name)) for name in data_names}
    known = set().union(*existing.values(), *(getattr(bpy.data, name) for name in (
        "libraries", "cache_files", "volumes", "texts", "sounds")))
    outside_images = []
    modules = config.get("modules") or {}
    catkit_polyhaven_begin(config.get("polyhavenRoot"))
    try:
        if original_mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        if config.get("sourceInput"):
            # Append only the model scene from our library. Opening the file as the
            # main file would replace the user's Blender project and window state.
            with bpy.data.libraries.load(config["sourceInput"], link=False) as (source, target):
                if len(source.scenes) != 1:
                    raise RuntimeError("The selected Blender source must contain one model scene.")
                target.scenes = source.scenes
            scene = target.scenes[0]
            if scene is None:
                raise RuntimeError("Blender could not load the selected model scene.")
            catkit_refuse_outside_files(config["work"], known)
            outside_images = catkit_drop_outside_images(config["work"], known)
        else:
            scene = bpy.data.scenes.new("CatKit temporary job")
        window.scene = scene
        scene.unit_settings.system = "METRIC"
        scene.unit_settings.scale_length = 1.0
        if config.get("input"):
            # Clips sampled at another rate keep their length only on whole frames.
            rate = catkit_glb_frame_rate(config["input"])
            if rate:
                scene.render.fps, scene.render.fps_base = rate, 1
            imported = bpy.ops.import_scene.gltf(filepath=config["input"], disable_bone_shape=True)
            if "FINISHED" not in imported:
                raise RuntimeError("Blender could not import the selected GLB.")
            catkit_restore_loops(config["input"], scene)
            catkit_restore_skinned_names(config["input"], scene)
        inspecting_pose = "inspectAt" in config
        if inspecting_pose:
            frame = config["inspectAt"] * scene.render.fps / scene.render.fps_base
            scene.frame_set(int(frame), subframe=frame % 1)
        else:
            # Asset code edits plain parented parts; the clip rig is rebuilt after it.
            catkit_unrig(scene)
            catkit_rest_armatures(scene)
        namespace = {
            "bpy": bpy, "catkit_scene": scene,
            "catkit_output_dir": config["work"], "__name__": "__catkit_job__",
            "catkit_references": config.get("references", {}),
            "catkit_palette": config.get("palette"),
            "catkit_make_palette": lambda palette=None: catkit_make_palette(palette if palette is not None else config.get("palette"), scene=scene),
            "catkit_assign_palette": catkit_assign_palette,
            "catkit_replace_palette_color": catkit_replace_palette_color,
            "catkit_profile_mesh": catkit_profile_mesh,
            "catkit_contact_hotspots": catkit_contact_hotspots,
            "catkit_generators": CatkitGenerators(scene, config.get("extraMeshRoot")),
            "catkit_soften": catkit_soften,
            "catkit_detail_uvs": catkit_detail_uvs,
            "catkit_detail_material": catkit_detail_material,
            "catkit_polyhaven_material": catkit_polyhaven_material,
            "catkit_apply_modifiers": catkit_apply_modifiers,
            "catkit_tile": catkit_tile,
            "catkit_sweep": catkit_sweep,
            "catkit_center": lambda: catkit_center(scene),
            "catkit_hair": catkit_hair,
            "catkit_paint_image": lambda name, shapes, size=1024, background="#ffffff": catkit_paint_image(
                name, shapes, size, background, config.get("palette")),
            "catkit_cutout_material": catkit_cutout_material,
            "catkit_card_tuft": catkit_card_tuft,
            "catkit_card_canopy": catkit_card_canopy,
            "catkit_card_strip": catkit_card_strip,
            "catkit_project_uvs": catkit_project_uvs,
            "catkit_paint_surface": catkit_paint_surface,
            "catkit_face_layer": catkit_face_layer,
            "catkit_voxels": lambda size=1 / 16, palette=None: catkit_voxels(
                size, palette if palette is not None else config.get("palette")),
            "catkit_voxels_from": lambda obj: catkit_voxels_from(obj, config.get("palette")),
            "catkit_read_vox": lambda path, size=1 / 16: catkit_read_vox(path, size, config.get("palette")),
            "catkit_source_vox": config.get("voxInput"),
            "catkit_pixel_canvas": CatkitPixelCanvas,
            "catkit_psx_material": catkit_psx_material,
            "catkit_psx_uvs": catkit_psx_uvs,
            "catkit_psx_fit_uvs": catkit_psx_fit_uvs,
            "catkit_psx_shade": catkit_psx_shade,
            "catkit_views": catkit_views,
            "catkit_loft": catkit_loft,
            "catkit_panel": catkit_panel,
            "catkit_join": catkit_join,
            "catkit_drop_hidden": catkit_drop_hidden,
            "catkit_atlas_uvs": catkit_atlas_uvs,
            "catkit_project_views": catkit_project_views,
            "catkit_view_material": catkit_view_material,
            # The overlay goes back to the agent beside the preview.
            "catkit_fit_check": lambda obj, views: catkit_fit_check(
                obj, views, os.path.join(config["work"], "fit-check.png")),
            **catkit_clip_helpers(scene),
        }
        # help() in a script describes the helpers bound to this job too.
        for name, helper in namespace.items():
            if name.startswith("catkit_") and callable(helper) and not helper.__doc__ and name in globals():
                helper.__doc__ = globals()[name].__doc__
        finder, hidden = catkit_serve_pack_modules(modules, namespace)
        module_warnings = [
            f"Pack module {name} is hidden by Python's or Blender's own {name} module; rename it." for name in hidden
        ]
        # What the asset code prints goes back to the agent, so it can read the
        # scene without saving a probe revision.
        printed = io.StringIO()
        try:
            with contextlib.redirect_stdout(printed):
                exec(compile(config["code"], "<CatKit asset code>", "exec"), namespace)
        except Exception as error:
            files = {catkit_module_file(name): source for name, source in modules.items()}
            files["<CatKit asset code>"] = config["code"]
            located = catkit_locate_error(error, files, module_warnings, printed.getvalue())
            if located is error:
                raise
            raise located from error
        finally:
            # Blender's reply carries all of stdout, so pass on only the tail the report
            # keeps: a script that prints a whole mesh would otherwise overflow it.
            sys.stdout.write(catkit_printed_tail(printed.getvalue(), 4000))
        if window.scene != scene:
            raise RuntimeError("Asset code changed the active scene. Keep all work in catkit_scene.")
        spots = globals().get("_PAINT_SPOTS")
        if spots:
            # The preview renders close-ups of what catkit_paint_surface painted.
            with open(os.path.join(config["work"], "paint-views.json"), "w", encoding="utf-8") as stream:
                json.dump(spots, stream)
            spots.clear()
        if bpy.context.object and bpy.context.object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        bpy.context.view_layer.update()
        catkit_resolve_palette_gradients(scene)
        catkit_check_expression_modifiers(scene)
        clip_warnings, clips = [], []
        if not inspecting_pose:
            clip_warnings = catkit_left_behind(scene)
            clips = catkit_rig(scene, clip_warnings)
            if catkit_imported_armatures(scene):
                catkit_track_active_actions(scene)
        rig_clips = catkit_armature_clips(scene)
        imported_rigs = catkit_imported_armatures(scene)
        skeleton = catkit_saved_skeleton(scene)
        expressions, expression_warnings = catkit_expression_report(scene)
        clip_warnings += expression_warnings
        depsgraph = bpy.context.evaluated_depsgraph_get()
        objects = []
        points = []
        materials = {}
        part_ramps = []
        for obj in scene.objects:
            if obj.type != "MESH":
                continue
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh(preserve_all_data_layers=True, depsgraph=depsgraph)
            try:
                mesh.calc_loop_triangles()
                ramps = catkit_palette_part_ramps(mesh, evaluated.matrix_world)
                if ramps:
                    part_ramps.append(f"{obj.name} ({ramps})")
                positions = [evaluated.matrix_world @ vertex.co for vertex in mesh.vertices]
                points.extend(positions)
                material_names = []
                for material in mesh.materials:
                    if material is None:
                        continue
                    material_names.append(material.name)
                    nodes = material.node_tree.nodes if material.use_nodes and material.node_tree else []
                    materials[material.name] = {
                        "name": material.name,
                        "usesNodes": material.use_nodes,
                        "nodeTypes": sorted(set(node.type for node in nodes)),
                        "images": sorted(set(node.image.name for node in nodes if node.type == "TEX_IMAGE" and node.image)),
                    }
                objects.append({
                    "name": obj.name, "vertices": len(mesh.vertices),
                    "triangles": len(mesh.loop_triangles), "polygons": len(mesh.polygons),
                    "uvLayers": [layer.name for layer in mesh.uv_layers],
                    "materials": material_names,
                    "scale": list(obj.scale),
                    "negativeScale": obj.matrix_world.determinant() < 0,
                })
            finally:
                evaluated.to_mesh_clear()
        triangles = sum(item["triangles"] for item in objects)
        if not points or triangles == 0:
            raise RuntimeError("The job produced no mesh faces. Create or retain a mesh before saving a revision.")
        unmapped = [item["name"] for item in objects
                    if not item["uvLayers"] and any(materials[name]["images"] for name in item["materials"])]
        if unmapped and config.get("output"):
            # The exported GLB would be invalid: its texture needs TEXCOORD_0.
            raise RuntimeError(
                "Image-textured meshes have no UV map: " + ", ".join(unmapped[:8])
                + (f" and {len(unmapped) - 8} more" if len(unmapped) > 8 else "")
                + ". Color new or rebuilt meshes with catkit_assign_palette(obj, catkit_make_palette(), "
                "'<palette color>') instead of reusing a material, or give them a UV map."
            )
        minimum = [min(point[axis] for point in points) for axis in range(3)]
        maximum = [max(point[axis] for point in points) for axis in range(3)]
        report = {
            "coordinateSystem": "Blender world space, meters: bounds [X,Y,Z], height=size[2], ground=Z0. GLB export converts Z-up to Y-up automatically.",
            "meshCount": len(objects),
            "vertices": sum(item["vertices"] for item in objects),
            "triangles": triangles,
            "bounds": {"min": minimum, "max": maximum, "size": [maximum[i] - minimum[i] for i in range(3)]},
            "objects": objects, "materials": list(materials.values()), "clips": clips,
            **({"rigClips": rig_clips} if rig_clips else {}),
            **({"expressions": expressions} if expressions else {}),
            **({"skeleton": {"bones": len(skeleton["bones"]), "meshes": skeleton["meshes"],
                             "attached": skeleton["attach"],
                             **({"standard": skeleton["standard"]} if skeleton.get("standard") else {})}}
               if skeleton else {}),
            "warnings": ([
                "Palette ramps run along parts instead of model height, so each part restarts "
                "the shadow-to-highlight sweep and segmented trim shows bands: "
                + ", ".join(part_ramps) + ". Reassign with the default world gradient or gradient=False."
            ] if part_ramps else []) + [
                f"The saved Blender file points at {name} outside the pack, so it was left out."
                for name in sorted(set(outside_images))
            ] + clip_warnings + module_warnings,
        }
        if finder.used:
            report["modules"] = finder.used
        if catkit_polyhaven_used():
            report["polyhaven"] = catkit_polyhaven_used()
        if printed.getvalue():
            text = printed.getvalue()
            report["printed"] = catkit_printed_tail(text, 4000)
        if config.get("output"):
            with catkit_follow_expression_tracks(scene):
                exported = bpy.ops.export_scene.gltf(
                    filepath=config["output"], export_format="GLB", export_apply=True,
                    use_active_scene=True, use_selection=False, export_cameras=False,
                    export_yup=True,
                    export_lights=False,
                    # Each NLA track is one clip, named by the track: action names can't be
                    # relied on, since the session may already have a "walk". Imported armatures
                    # keep their clips on tracks too, and actions mode would also export an
                    # active action or any other action a single armature could play.
                    # Scene extras carry the saved clips and skeleton to refinements of this GLB.
                    **({"export_animation_mode": "NLA_TRACKS"} if clips or imported_rigs else {}),
                    # The importer starts imported clips at the scene's first frame, not at 0.
                    **({"export_anim_slide_to_zero": True} if rig_clips else {}),
                    **({"export_extras": True} if clips or skeleton else {}),
                )
            if "FINISHED" not in exported:
                raise RuntimeError("Blender's GLB exporter did not finish.")
            if clips or rig_clips:
                catkit_mark_loops(config["output"], clips + rig_clips)
        if config.get("vox") and catkit_write_scene_vox(scene, config["vox"]):
            report["voxels"] = True
        if config.get("source"):
            for image in bpy.data.images:
                # This includes images loaded from a prior source revision. Pack
                # their pixels before the temporary reference files disappear.
                if image not in existing["images"] and image.source == "FILE" and image.has_data:
                    image.pack()
            catkit_forget_folders(scene, known)
            # Library export recursively includes only this scene and its dependencies.
            bpy.data.libraries.write(config["source"], {scene}, fake_user=True)
        with open(config["report"], "w", encoding="utf-8") as stream:
            json.dump(report, stream, allow_nan=False)
        print("CatKit job completed: " + str(triangles) + " evaluated triangles")
    finally:
        catkit_forget_pack_modules(modules)
        # Restore context even when import, user code, inspection, or export fails.
        if bpy.context.object and bpy.context.object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        window.scene = original_scene
        window.view_layer = original_layer
        for name in data_names:
            collection = getattr(bpy.data, name)
            for item in list(collection):
                if item not in existing[name]:
                    collection.remove(item, do_unlink=True)
        for obj in original_layer.objects:
            obj.select_set(obj in original_selected)
        original_layer.objects.active = original_active
        if original_active and original_mode != "OBJECT":
            bpy.ops.object.mode_set(mode=original_mode)
