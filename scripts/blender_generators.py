"""Curated mesh constructors backed by Extra Mesh Objects 0.4.1.

Loaded into a CatKit job script. The extension's geometry modules are imported
without registering operators or changing Blender's add-on preferences.
"""

import importlib
import math
import os
import sys
import types
from types import SimpleNamespace

import bpy
import bmesh


_EXTRA_MESH_VERSION = "0.4.1"
_EXTRA_MESH_PACKAGE = "catkit_extra_mesh_objects_041"


# A tenth of a millimetre: rings, coins and buttons are modelled at their real size.
_SMALLEST = 0.0001


def _finite(name, value, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    if minimum is not None and value < minimum or maximum is not None and value > maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return float(value)


def _count(name, value, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer from {minimum} to {maximum}")
    return value


def _location(value):
    if len(value) != 3:
        raise ValueError("location must contain X, Y, Z")
    return tuple(_finite("location coordinate", coordinate, -100000, 100000) for coordinate in value)


class CatkitGenerators:
    def __init__(self, scene, extra_mesh_root):
        self.scene = scene
        self.extra_mesh_root = extra_mesh_root

    def _module(self, name):
        root = self.extra_mesh_root
        manifest = os.path.join(root, "blender_manifest.toml") if root else ""
        if not os.path.isfile(manifest):
            folder = os.path.dirname(self._module.__code__.co_filename)
            installer = os.path.join(folder, "install_blender_extra_mesh.py")
            raise RuntimeError(
                "Extra Mesh Objects 0.4.1 is not installed for CatKit. Run "
                f'python "{installer}" with Python 3.11 or newer, then retry.'
            )
        with open(manifest, encoding="utf-8") as stream:
            source = stream.read()
        if 'id = "extra_mesh_objects"' not in source or f'version = "{_EXTRA_MESH_VERSION}"' not in source:
            raise RuntimeError("CatKit requires Extra Mesh Objects 0.4.1; reinstall the pinned extension.")
        package = sys.modules.get(_EXTRA_MESH_PACKAGE)
        if package is None:
            package = types.ModuleType(_EXTRA_MESH_PACKAGE)
            package.__path__ = [root]
            sys.modules[_EXTRA_MESH_PACKAGE] = package
        elif package.__path__ != [root]:
            raise RuntimeError("Extra Mesh Objects source path changed during this Blender session.")
        return importlib.import_module(f"{_EXTRA_MESH_PACKAGE}.{name}")

    def _object(self, name, verts, faces, location):
        if not isinstance(name, str) or not name.strip() or len(name) > 100:
            raise ValueError("name must be a nonempty string of at most 100 characters")
        if not verts or not faces or len(faces) > 20000:
            raise ValueError("generator produced no faces or exceeded 20,000 faces")
        position = _location(location)
        mesh = bpy.data.meshes.new(name)
        obj = None
        try:
            mesh.from_pydata(verts, [], faces)
            bm = bmesh.new()
            try:
                bm.from_mesh(mesh)
                bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
                bm.to_mesh(mesh)
            finally:
                bm.free()
            mesh.update()
            obj = bpy.data.objects.new(name, mesh)
            self.scene.collection.objects.link(obj)
            obj.location = position
            return obj
        except Exception:
            if obj is not None:
                bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh, do_unlink=True)
            raise

    def gear(self, name, *, teeth=12, radius=0.5, thickness=0.12,
             tooth_height=0.07, location=(0, 0, 0)):
        """Add a solid spur gear, centered on location, with its axle along Z."""
        teeth = _count("teeth", teeth, 4, 96)
        radius = _finite("radius", radius, _SMALLEST, 100)
        thickness = _finite("thickness", thickness, _SMALLEST, radius * 2)
        tooth_height = _finite("tooth_height", tooth_height, _SMALLEST, radius * 0.45)
        module = self._module("add_mesh_gears")
        verts, faces, _, _ = module.add_gear(
            teeth, radius, tooth_height, tooth_height * 0.75,
            thickness * 0.5, math.radians(20), width=thickness * 0.5,
            skew=0, conangle=0, crown=0,
        )
        obj = self._object(name, verts, faces, location)
        # Upstream leaves the two inner contours open. Close this specific
        # generated gear into a solid disk so its reported/exported faces agree.
        bm = bmesh.new()
        try:
            bm.from_mesh(obj.data)
            filled = bmesh.ops.holes_fill(
                bm, edges=[edge for edge in bm.edges if edge.is_boundary], sides=0,
            )
            if len(filled["faces"]) != 2 or any(not edge.is_manifold for edge in bm.edges):
                raise RuntimeError("Extra Mesh Objects generated an unexpected gear boundary")
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(obj.data)
            obj.data.update()
        except Exception:
            mesh = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh, do_unlink=True)
            raise
        finally:
            bm.free()
        return obj

    def beam(self, name, *, profile="I", width=0.3, height=0.4,
             length=2.0, wall=0.05, location=(0, 0, 0)):
        """Add a structural BOX/U/L/I/T beam; its long axis is Y."""
        methods = {"BOX": "create_beam", "U": "create_u_beam",
                   "L": "create_L_beam", "I": "create_I_beam", "T": "create_T_beam"}
        if profile not in methods:
            raise ValueError("profile must be BOX, U, L, I, or T")
        width = _finite("width", width, _SMALLEST, 100)
        height = _finite("height", height, _SMALLEST, 100)
        length = _finite("length", length, _SMALLEST, 1000)
        wall = _finite("wall", wall, _SMALLEST, min(width, height) * 0.2)
        module = self._module("add_mesh_beam_builder")
        params = SimpleNamespace(Type={"BOX": "0", "U": "1", "L": "3", "I": "4", "T": "5"}[profile],
                                 beamX=width, beamY=length, beamZ=height,
                                 beamW=wall, edgeA=0)
        verts, faces = getattr(module, methods[profile])(params)
        return self._object(name, verts, faces, location)

    def rounded_box(self, name, *, size=(1, 1, 1), radius=0.1,
                    segments=4, location=(0, 0, 0)):
        """Add a rounded cuboid, centered on location."""
        if len(size) != 3:
            raise ValueError("size must contain width, depth, height")
        size = tuple(_finite("size component", part, _SMALLEST, 100) for part in size)
        radius = _finite("radius", radius, _SMALLEST, min(size) * 0.5)
        segments = _count("segments", segments, 1, 12)
        module = self._module("add_mesh_round_cube")
        verts, faces = module.round_cube(radius=radius, arcdiv=segments,
                                         size=size)
        return self._object(name, verts, faces, location)

    def gem(self, name, *, radius=0.35, table_radius=0.18, crown_height=0.18,
            pavilion_height=0.3, sides=12, location=(0, 0, 0)):
        """Add a faceted gem around location; crown faces +Z."""
        radius = _finite("radius", radius, _SMALLEST, 100)
        table_radius = _finite("table_radius", table_radius, _SMALLEST, radius * 0.9)
        crown_height = _finite("crown_height", crown_height, _SMALLEST, 100)
        pavilion_height = _finite("pavilion_height", pavilion_height, _SMALLEST, 100)
        sides = _count("sides", sides, 4, 64)
        module = self._module("add_mesh_gemstones")
        verts, faces = module.add_gem(radius, table_radius, sides,
                                      pavilion_height, crown_height)
        return self._object(name, verts, faces, location)
