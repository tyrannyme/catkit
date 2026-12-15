"""Writes guide/helpers.md from the names a model's script really gets.

Run it with pnpm guide:helpers after changing a helper's parameters or description.
"""

import inspect
from pathlib import Path
import re
import sys
import tempfile

import bpy

SCRIPTS = Path(__file__).parent
# The file that defines the helpers, what they are for and the skill that shows them at work.
GROUPS = {
    "surfaces": ("Edges, detail textures, decals and faces", "blender-materials"),
    "palette": ("Turned shapes and the shared palette", "stylized-low-poly"),
    "shapes": ("Tubes, hair and ground tiles", "blender-modeling"),
    "generators": ("Gears, beams, boxes and gems", "blender-generators"),
    "construction": ("Looking for joints", "blender-modeling"),
    "views": ("Building from a drawing, and joining parts", "reference-to-model"),
    "paint": ("Painting by place on the model", "surface-painting"),
    "polyhaven": ("Scanned materials from Poly Haven", "polyhaven"),
    "cards": ("Leaves, grass and vines", "foliage"),
    "voxels": ("Voxels", "voxel-art"),
    "psx": ("PS1 looks", "ps1-style"),
    "clips": ("Skeletons, clips and expressions", "character-animation"),
}
# What a helper returns, when that has methods of its own.
RETURNS = {
    "catkit_paint_surface": ("surface", "CatkitSurface"),
    "catkit_face_layer": ("layer", "CatkitFaceLayer"),
    "catkit_views": ("view", "CatkitView"),
    "catkit_voxels": ("grid", "CatkitVoxelGrid"),
    "catkit_pixel_canvas": ("canvas", "CatkitPixelCanvas"),
    "catkit_mesh_part": ("part", "CatkitMeshPart"),
}
# Helpers whose arguments have a format of their own: the guide shows their whole description.
WHOLE = {"catkit_paint_image"}
INTRO = """# Blender helpers: every `catkit_*` name in a script, with its parameters

Model scripts and pack modules have all of these without an import. `help(catkit_soften)` prints a
helper's whole description, and the skill named with each group shows them at work.

These names are values: `catkit_scene` is the scene to build in, `catkit_palette` the palette the
build was given, `catkit_references` its reference files by ID, `catkit_output_dir` a folder for
files the script needs for itself, and `catkit_source_vox` the model's MagicaVoxel file, if any.
"""


def signature(function):
    text = str(inspect.signature(function)).replace("(self, ", "(").replace("(self)", "()")
    return text.replace("=0.0625", "=1/16")


def first_sentence(*documented):
    for item in documented:
        text = " ".join((inspect.getdoc(item) or "").split("\n\n")[0].split()) if item else ""
        if text:
            end = re.search(r"\.(?= [A-Z`])", text)
            return text[: end.end()] if end else text
    raise SystemExit(f"{documented[0]} needs a docstring: the guide shows its first sentence.")


def methods(kind):
    return [
        (name, function)
        for name, function in vars(kind).items()
        if not name.startswith("_") and inspect.isfunction(function)
    ]


def given_to_scripts(loaded):
    """The globals of a script, taken from a job that runs one."""
    taken = {}
    sys.modules["helper_guide"] = type("Taker", (), {"take": staticmethod(taken.update)})
    code = "import helper_guide\nbpy.ops.mesh.primitive_cube_add()\nhelper_guide.take(globals())"
    with tempfile.TemporaryDirectory() as work:
        loaded["run_catkit_job"]({"work": work, "code": code, "report": f"{work}/report.json"})
    return {name: value for name, value in taken.items() if name.startswith("catkit_")}


def page(loaded):
    groups = {name: [] for name in GROUPS}

    def defined_in(function):
        return groups[Path(function.__code__.co_filename).stem.removeprefix("blender_")]

    for name, value in given_to_scripts(loaded).items():
        kind = value if inspect.isclass(value) else type(value)
        if inspect.isfunction(value):
            # One bound to the job is described by the function it calls.
            described = loaded.get(name, value)
            lines = defined_in(described)
            lines.append(f"- `{name}{signature(value)}`: {first_sentence(described, value)}")
            if name in WHOLE:
                rest = inspect.getdoc(described).split("\n\n", 1)[1]
                lines.append(f"\n```text\n{rest}\n```\n")
        elif inspect.isclass(value):
            lines = defined_in(kind.__init__)
            lines.append(f"- `{name}{signature(kind.__init__)}`: {first_sentence(kind)}")
        elif kind.__name__.startswith("Catkit"):
            defined_in(kind.__init__).extend(
                f"- `{name}.{method}{signature(function)}`: {first_sentence(function)}"
                for method, function in methods(kind)
            )
        if name in RETURNS:
            called, returned = RETURNS[name]
            lines.extend(
                f"  - `{called}.{method}{signature(function)}`: {first_sentence(function)}"
                for method, function in methods(loaded[returned])
            )
    sections = [
        f"## {title}\n\nSkill: `{skill}`.\n\n" + "\n".join(groups[file])
        for file, (title, skill) in GROUPS.items()
    ]
    return "\n\n".join([INTRO.strip(), *sections]) + "\n"


loaded = {"__name__": "catkit_helpers", "bpy": bpy}
for name in (*GROUPS, "job"):
    file = SCRIPTS / f"blender_{name}.py"
    exec(compile(file.read_text(encoding="utf-8"), str(file), "exec"), loaded)
Path(sys.argv[sys.argv.index("--") + 1]).write_text(page(loaded), encoding="utf-8")
