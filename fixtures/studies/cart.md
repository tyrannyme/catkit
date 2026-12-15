# Cart: spend geometry on construction

Kenney Fantasy Town Kit 2.0 cart, CC0. Measured from the supplied local GLB:
608 triangles, 940 glTF position entries, one material. Bounds in imported Blender
Z-up units: X 0.893, Y 1.340, Z 0.5355 (width:length:height ≈ 1:1.50:0.60).
These are source dimensions, not a recommendation for human-scale cart size.

The low bed, exposed wheels, long shafts and large gaps under the rails carry
recognition. The side posts stand above the rail, and the wheels have actual
width, faceted rims and recessed centers. They are not circles painted onto a
box. The bed stays broad and quiet: its surface does not need individually
modeled fine grain. In the 48px-tall study, the wheel/bed relationship and open
rails still read; the hub detail contributes little.

The actual triangle view separates silhouette and construction costs from color.
Plan the whole assembly first, then repeat consistent rails and posts. In an
original prop, move the silhouette deliberately: deeper bed for cargo, larger
wheels for rough ground, wider shafts for a harness. Do not sprinkle unrelated
bevels, bolts and crooked planks over a generic rectangle to imitate craft.

The palette is a 512×512 PNG (11,143 bytes), referenced by one material. It has
broad color/value regions rather than plank photographs. UVs sample those regions
to create surface color variation. `read_asset_study` topic `palette` shows the
actual map and the helper workflow. Geometry and color variation solve different
problems: the openings and rim relief remain visible in the clay wire view.

The vendored original GLB references `Textures/colormap.png`; the adjacent image
is included. CatKit's existing cart fixture contains that image embedded. Study
renders use the same model without changing its topology, with neutral lighting.
The distance images are downsampled orthographic examples, not measured gameplay.
