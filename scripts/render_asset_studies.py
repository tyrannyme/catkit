"""Reproduce the measured study renders in a NEW headless Blender process.
Run: blender --background --factory-startup --python scripts/render_asset_studies.py [-- barrel ...]
Then use compose_asset_studies.py with system Pillow to arrange the contact sheets.
"""
import bpy
import json
import math
import struct
from pathlib import Path
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1] / 'fixtures/studies'

def render(name):
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    before = set(bpy.data.images)
    bpy.ops.import_scene.gltf(filepath=str(ROOT / (name + '.glb')))
    objects = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    points = [o.matrix_world @ v.co for o in objects for v in o.data.vertices]
    lo = Vector([min(v[i] for v in points) for i in range(3)])
    hi = Vector([max(v[i] for v in points) for i in range(3)])
    center = (hi + lo) / 2
    extent = max(hi-lo)
    materials = set(m for o in objects for m in o.data.materials if m)
    triangles = 0
    for obj in objects:
        obj.data.calc_loop_triangles()
        triangles += len(obj.data.loop_triangles)
    raw = (ROOT / (name + '.glb')).read_bytes()
    length = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    images = [i for i in bpy.data.images if i not in before]
    for image in images:
        if image.packed_file:
            (ROOT / f"{name}-texture-{images.index(image)}.png").write_bytes(image.packed_file.data)
        _ = image.pixels[:4]
    report = {'triangles':triangles, 'blenderVertices':sum(len(o.data.vertices) for o in objects),
              'exportVertices':sum(doc['accessors'][i]['count'] for i in {p['attributes']['POSITION'] for m in doc['meshes'] for p in m['primitives']}),
              'materials':len(materials), 'sizeXYZ':[round(v,4) for v in hi-lo],
              'textures':[{'name':i.name,'size':list(i.size)} for i in images],
              'embeddedImageBytes':[doc['bufferViews'][i['bufferView']]['byteLength'] for i in doc.get('images',[]) if 'bufferView' in i]}
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 20
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 320
    scene.render.resolution_y = 320
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.film_transparent = True
    scene.view_settings.view_transform = 'Standard'
    scene.world.color = (.35,.35,.35)
    camera_data = bpy.data.cameras.new('Study Camera')
    camera = bpy.data.objects.new('Study Camera',camera_data)
    scene.collection.objects.link(camera)
    camera.location = center + Vector((1.3,-1.8,1.2))*extent
    camera.rotation_euler = (center-camera.location).to_track_quat('-Z','Y').to_euler()
    camera_data.type='ORTHO'
    camera_data.ortho_scale=extent*1.65
    scene.camera=camera
    light_data=bpy.data.lights.new('Study softbox','AREA')
    light_data.energy=700*extent*extent
    light_data.shape='DISK'
    light_data.size=4*extent
    light=bpy.data.objects.new('Study softbox',light_data)
    scene.collection.objects.link(light)
    light.location=center+Vector((-3,-4,6))*extent
    light.rotation_euler=(center-light.location).to_track_quat('-Z','Y').to_euler()
    scene.render.filepath=str(ROOT/(name+'-shaded.png'))
    bpy.ops.render.render(write_still=True)
    black=bpy.data.materials.new('Topology ink');black.diffuse_color=(.02,.025,.035,1)
    black.use_nodes=True
    black.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value=(.02,.025,.035,1)
    clay=bpy.data.materials.new('Topology clay');clay.use_nodes=True
    clay.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value=(.65,.70,.72,1)
    for obj in objects:
        obj.data.materials.clear();obj.data.materials.append(clay)
        for face in obj.data.polygons:face.material_index=0
        wire=obj.copy();wire.data=obj.data.copy();scene.collection.objects.link(wire)
        wire.data.materials.clear();wire.data.materials.append(black)
        for face in wire.data.polygons:face.material_index=0
        mod=wire.modifiers.new('Actual imported triangle edges','WIREFRAME');mod.thickness=extent*.0017;mod.use_replace=True;mod.offset=1
    scene.render.filepath=str(ROOT/(name+'-wire.png'))
    bpy.ops.render.render(write_still=True)
    return report

# Pass study names after -- to render only those; measurements for others are kept.
import sys
names = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else ['cart','chair','tree','barrel','handcart']
path = ROOT/'measurements.json'
reports = json.loads(path.read_text()) if path.exists() else {}
reports.update({name:render(name) for name in names})
path.write_text(json.dumps(reports,indent=2)+'\n')
