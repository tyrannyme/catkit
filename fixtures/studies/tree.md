# Tree: a profile with a few deliberate changes

Kenney Nature Kit 2.1 tree_simple, CC0. Measured: 62 triangles, 120 unique glTF
position-accessor entries, two plain materials, no textures. Imported Blender
Z-up bounds: 0.3546 × 0.4095 × 1.5194; height is about 3.71 times maximum width.
The two primitives share a position accessor; summing that accessor per material
would misleadingly report 240 vertices. Normals/seams also separate vertices, so
neither count should be described as 120 distinct spatial corners.

The narrow crown is a designed profile: capped tip, wider shoulder, long broad
sides, and a narrower base. The exposed trunk counterbalances the crown. Its
few large facets give lighting room to work. Two color roles separate foliage
from wood without an atlas; random green faces are unnecessary here.

At 48px tall the crown/trunk proportion remains the dominant signal. A more
rounded broadleaf tree calls for a different mass profile, not simply more
subdivisions of this narrow one. For a forest family, vary the silhouette and
height intentionally while retaining related crown/trunk proportions and colors.
Check overlap from the game camera: crowns that read individually may form an
undifferentiated wall when repeated.

`catkit_profile_mesh(name, [(height, radius), ...], segments=8)` provides an
editable starting point for rotational forms. Place rings at shoulder/base
changes, then offset selected vertices or assemble masses if asymmetry serves
the species. The helper is a construction tool, not a universal tree generator.
