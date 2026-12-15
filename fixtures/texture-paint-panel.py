import bpy
from array import array
mesh = bpy.data.meshes.new('PaintPanel')
mesh.from_pydata([(-1,0,0),(1,0,0),(1,0,2),(-1,0,2)], [], [(0,1,2,3)])
mesh.update()
obj = bpy.data.objects.new('PaintPanel', mesh)
catkit_scene.collection.objects.link(obj)
uv = mesh.uv_layers.new(name='UVMap')
for loop, coord in zip(uv.data, [(0,0),(1,0),(1,1),(0,1)]):
    loop.uv = coord
image = bpy.data.images.new('PanelArtwork', width=256, height=256, alpha=True)
pixels = array('f')
for y in range(256):
    for x in range(256):
        color = (0.12,0.42,0.45,1) if x > 24 else (0.85,0.28,0.12,1)
        pixels.extend(color)
image.pixels.foreach_set(pixels)
image.pack()
mat = bpy.data.materials.new('PaintedPanel')
mat.use_nodes = True
bsdf = mat.node_tree.nodes.get('Principled BSDF')
bsdf.inputs['Roughness'].default_value = 0.8
node = mat.node_tree.nodes.new('ShaderNodeTexImage')
node.image = image
mat.node_tree.links.new(node.outputs['Color'], bsdf.inputs['Base Color'])
obj.data.materials.append(mat)
