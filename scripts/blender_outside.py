"""Keep a file somebody else made from bringing in files it only points at."""

import os
import bpy


def catkit_beside(path, folder):
    """Whether a file is in a folder or below it. Names are compared first, so a path that
    leads elsewhere, such as another computer's share, is never even looked up."""
    for resolve in (os.path.abspath, os.path.realpath):
        root = resolve(folder)
        try:
            if os.path.commonpath([root, resolve(path)]) != root:
                return False
        except ValueError:  # Another drive on Windows.
            return False
    return True


def catkit_drop_outside_images(folder, known=()):
    """Point images that aren't in the folder, or packed, at a file of their name in it instead.

    Blender reads a picture only when something needs it, so this comes before. Returns their names."""
    dropped = []
    for image in bpy.data.images:
        if image in known or image.packed_file or image.source in {"GENERATED", "VIEWER"}:
            continue
        path = bpy.path.abspath(image.filepath, library=image.library)
        if image.filepath and not catkit_beside(path, folder):
            # A Windows path too, on any system.
            name = image.filepath.replace("\\", "/").rpartition("/")[2] or image.name
            # A name alone is a picture that was missing already when the file was saved.
            if image.filepath != "//" + name:
                dropped.append(name)
            image.filepath = os.path.join(folder, name)
    return dropped


def catkit_refuse_outside_files(folder, known=()):
    """Stop at whatever else a scene reads from files outside the folder: these make its shapes."""
    blocks = [block for name in ("libraries", "cache_files", "volumes") for block in getattr(bpy.data, name)]
    sources = [(block.filepath, block.library) for block in blocks if block not in known]
    sources += [(modifier.filepath, item.library) for item in bpy.data.objects if item not in known
                for modifier in item.modifiers if getattr(modifier, "filepath", "")]
    for path, library in sources:
        if path and not catkit_beside(bpy.path.abspath(path, library=library), folder):
            raise RuntimeError(f"It reads {path.replace(chr(92), '/').rpartition('/')[2]} from outside its own folder. "
                               "In Blender, apply or make local what uses it, then save the file again.")
    for group in bpy.data.node_groups:
        if group not in known and any(node.bl_idname.startswith("GeometryNodeImport") for node in group.nodes):
            raise RuntimeError(f"Its geometry nodes ({group.name}) read a file. Apply them in Blender, then save it again.")


def catkit_path_fields(struct):
    """The fields of something in Blender that hold a path. An image's is the one that doesn't reload it."""
    for field in struct.bl_rna.properties:
        if field.type != "STRING" or field.is_readonly:
            continue
        if field.identifier == "filepath" and "filepath_raw" in struct.bl_rna.properties:
            continue
        if field.identifier == "filepath" or field.subtype in {"FILE_PATH", "DIR_PATH"}:
            yield struct, field


def catkit_forget_folders(scene, known=()):
    """Leave no folder of this computer in a scene about to be saved. Its pictures and fonts are
    packed, so their names are enough."""
    for font in bpy.data.fonts:
        if font not in known and font.filepath != "<builtin>" and not font.packed_file:
            if os.path.isfile(bpy.path.abspath(font.filepath)):
                font.pack()
    blocks = [block for block in bpy.data.user_map() if block not in known and not block.library]
    parts = [scene.render, scene.render.bake]
    for block in blocks:
        trees = [block, getattr(block, "node_tree", None)]
        parts += [part for tree in trees for part in getattr(tree, "nodes", ())]
        parts += [*getattr(block, "modifiers", ()), *getattr(block, "packed_files", ())]
    for struct, field in [found for part in (*blocks, *parts) for found in catkit_path_fields(part)]:
        path = getattr(struct, field.identifier)
        if path == "<builtin>":
            continue
        # Blender saves the whole field, and behind a shorter path the end of the one before
        # would still be there.
        setattr(struct, field.identifier, " " * field.length_max)
        name = path.replace("\\", "/").rstrip("/").rpartition("/")[2]
        setattr(struct, field.identifier, "//" + name if path else "")
