"""PS1-style surfaces for CatKit jobs: small textures painted pixel by pixel,
reduced to a few colours with ordered dithering, nearest-filtered materials with
1-bit cutouts, texel-density UVs and lighting baked into vertex colours."""

from functools import wraps
import math

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


_PSX_TEXTURE = "catkit_psx_texture"
_PSX_SHADE = "CatKitShade"
_PSX_BAYER = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) / 16 + 1 / 32
# A 3x5 pixel font for labels, price displays, keys and signs.
_PSX_FONT = {
    "0": "###,#.#,#.#,#.#,###", "1": ".#.,##.,.#.,.#.,###", "2": "##.,..#,.#.,#..,###",
    "3": "##.,..#,.#.,..#,##.", "4": "#.#,#.#,###,..#,..#", "5": "###,#..,##.,..#,##.",
    "6": ".##,#..,###,#.#,###", "7": "###,..#,.#.,.#.,.#.", "8": "###,#.#,###,#.#,###",
    "9": "###,#.#,###,..#,##.", "A": ".#.,#.#,###,#.#,#.#", "B": "##.,#.#,##.,#.#,##.",
    "C": ".##,#..,#..,#..,.##", "D": "##.,#.#,#.#,#.#,##.", "E": "###,#..,##.,#..,###",
    "F": "###,#..,##.,#..,#..", "G": ".##,#..,#.#,#.#,.##", "H": "#.#,#.#,###,#.#,#.#",
    "I": "###,.#.,.#.,.#.,###", "J": "..#,..#,..#,#.#,.#.", "K": "#.#,#.#,##.,#.#,#.#",
    "L": "#..,#..,#..,#..,###", "M": "#.#,###,###,#.#,#.#", "N": "##.,#.#,#.#,#.#,#.#",
    "O": ".#.,#.#,#.#,#.#,.#.", "P": "##.,#.#,##.,#..,#..", "Q": ".#.,#.#,#.#,##.,.##",
    "R": "##.,#.#,##.,#.#,#.#", "S": ".##,#..,.#.,..#,##.", "T": "###,.#.,.#.,.#.,.#.",
    "U": "#.#,#.#,#.#,#.#,###", "V": "#.#,#.#,#.#,#.#,.#.", "W": "#.#,#.#,###,###,#.#",
    "X": "#.#,#.#,.#.,#.#,#.#", "Y": "#.#,#.#,.#.,.#.,.#.", "Z": "###,..#,.#.,#..,###",
    ".": "...,...,...,...,.#.", ",": "...,...,...,.#.,#..", ":": "...,.#.,...,.#.,...",
    "-": "...,...,###,...,...", "+": "...,.#.,###,.#.,...", "/": "..#,..#,.#.,#..,#..",
    "$": ".##,##.,.#.,.##,##.", "%": "#.#,..#,.#.,#..,#.#", "!": ".#.,.#.,.#.,...,.#.",
    "?": "##.,..#,.#.,...,.#.", "'": ".#.,.#.,...,...,...", "#": "#.#,###,#.#,###,#.#",
    " ": "...,...,...,...,...",
}


def _keeps_text(paint):
    """Paint around text: letters stay exactly as written, whatever goes over them."""
    @wraps(paint)
    def keep(self, *args, **kwargs):
        if not self.locked.any():
            return paint(self, *args, **kwargs)
        rgb, alpha = self.rgb[self.locked].copy(), self.alpha[self.locked].copy()
        result = paint(self, *args, **kwargs)
        self.rgb[self.locked], self.alpha[self.locked] = rgb, alpha
        return result
    return keep


def _psx_rgb(color):
    if isinstance(color, str) and len(color) == 7 and color[0] == "#":
        try:
            return np.array([int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)])
        except ValueError:
            pass
    if isinstance(color, (tuple, list)) and len(color) == 3:
        return np.clip(np.array(color, float), 0, 1)
    raise ValueError(f"Colours are '#rrggbb' (or an sRGB 0-1 tuple), not {color!r}.")


class CatkitPixelCanvas:
    """A small texture painted pixel by pixel, as PS1 artists did.

    Pixel (0, 0) is the top-left corner, x runs right and y down, as in a pixel
    art editor. Colours are display "#rrggbb". Every method paints over what is
    there and returns the canvas, so calls chain. Paint at the final size: 64 or
    128 pixels for a prop, up to 256 for an atlas.
    """

    def __init__(self, width=128, height=None, background="#808080"):
        height = width if height is None else height
        for side in (width, height):
            if side not in (16, 32, 64, 128, 256):
                raise ValueError("PS1 textures are 16, 32, 64, 128 or 256 pixels on a side; "
                                 "a texture page stops at 256.")
        self.width, self.height = width, height
        self.rgb = np.broadcast_to(_psx_rgb(background), (height, width, 3)).copy()
        self.alpha = np.ones((height, width), bool)
        # Text pixels: later strokes and dithering leave them as written.
        self.locked = np.zeros((height, width), bool)

    def _box(self, x, y, w, h):
        x0, y0 = max(int(x), 0), max(int(y), 0)
        return x0, y0, min(int(x + w), self.width), min(int(y + h), self.height)

    def fill(self, color):
        """Paint everything, text included."""
        self.rgb[...] = _psx_rgb(color)
        self.alpha[...] = True
        self.locked[...] = False
        return self

    def unlock(self, x, y, w, h):
        """Let later strokes paint over the text in a block again."""
        x0, y0, x1, y1 = self._box(x, y, w, h)
        self.locked[y0:y1, x0:x1] = False
        return self

    @_keeps_text
    def rect(self, x, y, w, h, color, outline=None):
        """Fill a w x h block from its top-left pixel; `outline` draws a 1-pixel border."""
        x0, y0, x1, y1 = self._box(x, y, w, h)
        self.rgb[y0:y1, x0:x1] = _psx_rgb(color)
        self.alpha[y0:y1, x0:x1] = True
        if outline is not None:
            self.line(x, y, x + w - 1, y, outline).line(x, y + h - 1, x + w - 1, y + h - 1, outline)
            self.line(x, y, x, y + h - 1, outline).line(x + w - 1, y, x + w - 1, y + h - 1, outline)
        return self

    @_keeps_text
    def line(self, x0, y0, x1, y1, color):
        """A 1-pixel line between two pixel centres, both ends included."""
        steps = max(abs(int(x1) - int(x0)), abs(int(y1) - int(y0)), 1)
        rgb = _psx_rgb(color)
        for i in range(steps + 1):
            x = round(x0 + (x1 - x0) * i / steps)
            y = round(y0 + (y1 - y0) * i / steps)
            if 0 <= x < self.width and 0 <= y < self.height:
                self.rgb[y, x] = rgb
                self.alpha[y, x] = True
        return self

    @_keeps_text
    def ellipse(self, cx, cy, rx, ry, color):
        """Fill the pixels whose centres lie inside an ellipse, in pixel units."""
        y, x = np.mgrid[0:self.height, 0:self.width] + .5
        inside = ((x - cx) / max(rx, 1e-6)) ** 2 + ((y - cy) / max(ry, 1e-6)) ** 2 <= 1
        self.rgb[inside] = _psx_rgb(color)
        self.alpha[inside] = True
        return self

    @_keeps_text
    def pixels(self, rows, key, at=(0, 0)):
        """Paint pixel art written as text rows; each character maps to a colour
        through `key`, "." leaves a pixel alone and a key of None cuts it out."""
        if isinstance(rows, str):
            rows = [row.strip() for row in rows.strip("\n").split("\n")]
        colors = {char: (None if value is None else _psx_rgb(value)) for char, value in key.items()}
        for dy, row in enumerate(rows):
            for dx, char in enumerate(row):
                if char == ".":
                    continue
                if char not in colors:
                    raise ValueError(f"Pixel row {dy} uses {char!r}, which the key does not map.")
                x, y = at[0] + dx, at[1] + dy
                if 0 <= x < self.width and 0 <= y < self.height:
                    if colors[char] is None:
                        self.alpha[y, x] = False
                    else:
                        self.rgb[y, x] = colors[char]
                        self.alpha[y, x] = True
        return self

    @staticmethod
    def text_size(words, scale=1, spacing=1):
        """(width, height) in pixels that text() takes, lines included."""
        lines = str(words).split("\n")
        width = max(len(line) for line in lines) * (3 + spacing) * scale - spacing * scale
        return max(width, 0), (len(lines) * 6 - 1) * scale

    def text(self, x, y, words, color, scale=1, spacing=1, width=None, align="left", height=None):
        """Write in a 3x5 pixel font (A-Z, 0-9 and . , : - + / $ % ! ? ' #): labels,
        price displays, keys and signs. Each character is 3 x 5 pixels times
        `scale`; "\n" starts a new line 6 pixels lower. With `width` (and `height`),
        the text must fit that block, aligned "left", "center" or "right" inside it;
        measure first with text_size(). Text never covers earlier text. Letters are locked: later strokes, grime
        and dithering paint around them, so text stays readable; unlock() frees a block.
        """
        if align not in ("left", "center", "right"):
            raise ValueError('align is "left", "center" or "right".')
        text_width, text_height = self.text_size(words, scale, spacing)
        if width is not None and text_width > width:
            raise ValueError(f"{words!r} is {text_width} px wide at scale {scale} but the block is {width}: "
                             "use scale 1, fewer letters, a line break or a wider block.")
        if height is not None and text_height > height:
            raise ValueError(f"{words!r} is {text_height} px tall at scale {scale} but the block is {height}: "
                             "use scale 1, one line, or a taller block.")
        if x + (width or text_width) > self.width or y + text_height > self.height or x < 0 or y < 0:
            raise ValueError(f"{words!r} needs {text_width}x{text_height} px at ({x}, {y}) and runs off the "
                             f"{self.width}x{self.height} canvas.")
        x0, y0, x1, y1 = self._box(x, y, width or text_width, text_height)
        if self.locked[y0:y1, x0:x1].any():
            raise ValueError(f"{words!r} at ({x}, {y}) would cover text written earlier; move it into its own "
                             "block (text_size() measures it) or unlock() the old text first.")
        rgb = _psx_rgb(color)
        for row, line in enumerate(str(words).upper().split("\n")):
            line_width = self.text_size(line, scale, spacing)[0]
            slack = 0 if width is None else width - line_width
            cursor = int(x) + {"left": 0, "center": slack // 2, "right": slack}[align]
            top = y + row * 6 * scale
            for char in line:
                glyph = _PSX_FONT.get(char)
                if glyph is None:
                    raise ValueError(f"The pixel font has no {char!r}.")
                for gy, glyph_row in enumerate(glyph.split(",")):
                    for gx, bit in enumerate(glyph_row):
                        if bit == "#":
                            x0, y0, x1, y1 = self._box(cursor + gx * scale, top + gy * scale, scale, scale)
                            self.rgb[y0:y1, x0:x1] = rgb
                            self.alpha[y0:y1, x0:x1] = True
                            self.locked[y0:y1, x0:x1] = True
                cursor += (3 + spacing) * scale
        return self

    @_keeps_text
    def gradient(self, x, y, w, h, top, bottom):
        """A vertical blend from `top` to `bottom`; texture() dithers it into bands."""
        x0, y0, x1, y1 = self._box(x, y, w, h)
        if y1 <= y0 or x1 <= x0:
            return self
        t = np.linspace(0, 1, y1 - y0)[:, None, None]
        self.rgb[y0:y1, x0:x1] = _psx_rgb(top) * (1 - t) + _psx_rgb(bottom) * t
        self.alpha[y0:y1, x0:x1] = True
        return self

    @_keeps_text
    def bevel(self, x, y, w, h, light, dark, width=1):
        """Paint a bevel instead of modelling one: `light` along the top and left
        edges, `dark` along the bottom and right, as if lit from the top left."""
        light, dark = _psx_rgb(light), _psx_rgb(dark)
        x0, y0, x1, y1 = self._box(x, y, w, h)
        for i in range(int(width)):
            if y0 + i < y1:
                self.rgb[y0 + i, x0:x1 - i] = light
            if x0 + i < x1:
                self.rgb[y0:y1 - i, x0 + i] = light
            if y1 - 1 - i >= y0:
                self.rgb[y1 - 1 - i, x0 + i:x1] = dark
            if x1 - 1 - i >= x0:
                self.rgb[y0 + i:y1, x1 - 1 - i] = dark
        return self

    @_keeps_text
    def noise(self, amount=.12, scale=1, x=0, y=0, w=None, h=None, seed=0, color=None):
        """Mottle an area: brightness wobble of +/- `amount`, in blobs `scale`
        pixels wide, or toward `color` when given (stains, rust, moss)."""
        x0, y0, x1, y1 = self._box(x, y, w or self.width, h or self.height)
        rng = np.random.default_rng(seed)
        cells = (math.ceil((y1 - y0) / scale) + 1, math.ceil((x1 - x0) / scale) + 1)
        field = rng.random(cells)
        field = np.kron(field, np.ones((int(scale), int(scale))))[:y1 - y0, :x1 - x0]
        area = self.rgb[y0:y1, x0:x1]
        if color is None:
            area *= 1 + (field[..., None] * 2 - 1) * amount
        else:
            mix = (field[..., None] * amount)
            area[...] = area * (1 - mix) + _psx_rgb(color) * mix
        np.clip(area, 0, 1, out=area)
        return self

    @_keeps_text
    def grime(self, color="#2e2419", amount=.6, x=0, y=0, w=None, h=None, seed=0, edges=True):
        """Dirt that gathers toward the bottom of an area (and its edges): the
        painted-in wear that makes PS1 horror props read as old."""
        x0, y0, x1, y1 = self._box(x, y, w or self.width, h or self.height)
        if y1 <= y0 or x1 <= x0:
            return self
        rng = np.random.default_rng(seed)
        down = np.linspace(0, 1, y1 - y0)[:, None] ** 2
        weight = np.broadcast_to(down, (y1 - y0, x1 - x0)).copy()
        if edges:
            across = np.abs(np.linspace(-1, 1, x1 - x0))[None, :] ** 6
            weight = np.maximum(weight, across * .7)
        weight *= .5 + rng.random(weight.shape)
        mix = np.clip(weight * amount, 0, 1)[..., None]
        area = self.rgb[y0:y1, x0:x1]
        area[...] = area * (1 - mix) + _psx_rgb(color) * mix
        return self

    @_keeps_text
    def cut(self, x, y, w, h):
        """Cut a block out: 1-bit transparency for grilles, fences, lace and holes."""
        x0, y0, x1, y1 = self._box(x, y, w, h)
        self.alpha[y0:y1, x0:x1] = False
        return self

    def uv_rect(self, x, y, w, h):
        """(u0, v0, u1, v1) of a pixel block, for catkit_psx_fit_uvs."""
        return (x / self.width, 1 - (y + h) / self.height, (x + w) / self.width, 1 - y / self.height)

    def texture(self, name, colors=32, dither=True):
        """Reduce to at most `colors` colours (16 for a 4-bit CLUT, up to 256),
        dithering blends with a 4x4 ordered pattern, and return a packed image."""
        if not 2 <= colors <= 256:
            raise ValueError("colors is the palette size: 2 to 256 (16 is a 4-bit PS1 texture).")
        rgb = np.clip(self.rgb, 0, 1)
        palette = _psx_palette(rgb[self.alpha] if self.alpha.any() else rgb.reshape(-1, 3), colors)
        if dither and len(palette) > 1:
            # Offset each pixel by the Bayer threshold, scaled to the palette's spacing.
            gaps = np.sqrt(((palette[:, None] - palette[None]) ** 2).sum(-1))
            np.fill_diagonal(gaps, np.inf)
            spread = float(np.median(gaps.min(1)))
            threshold = np.tile(_PSX_BAYER, (self.height // 4 + 1, self.width // 4 + 1))
            rgb = rgb + (threshold[:self.height, :self.width, None] - .5) * spread * ~self.locked[..., None]
        index = ((rgb[..., None, :] - palette[None, None]) ** 2).sum(-1).argmin(-1)
        reduced = palette[index]
        pixels = np.concatenate([reduced, self.alpha[..., None].astype(float)], axis=-1)
        image = bpy.data.images.new(name, self.width, self.height, alpha=True)
        image.colorspace_settings.name = "sRGB"
        image.pixels.foreach_set(pixels[::-1].astype(np.float32).ravel())  # Blender rows run bottom-up
        image.pack()
        image[_PSX_TEXTURE] = 1
        return image


def _psx_palette(colors, count):
    """Median cut: split the widest box of colours until there are `count`."""
    unique = np.unique(np.round(colors * 255).astype(int), axis=0) / 255
    if len(unique) <= count:
        return unique
    boxes = [unique]
    while len(boxes) < count:
        widest = max(range(len(boxes)), key=lambda i: np.ptp(boxes[i], 0).max() if len(boxes[i]) > 1 else -1)
        box = boxes[widest]
        if len(box) < 2:
            break
        axis = np.ptp(box, 0).argmax()
        box = box[box[:, axis].argsort()]
        boxes[widest:widest + 1] = [box[:len(box) // 2], box[len(box) // 2:]]
    return np.array([box.mean(0) for box in boxes])


def catkit_psx_material(name, image, cutout=None, vertex_colors=False, unlit=False):
    """A PS1 material: the texture point-sampled (crisp texels, exported NEAREST),
    no specular sheen, and no normal or roughness maps.

    cutout makes transparent pixels 1-bit holes (glTF alpha MASK); by default it
    is on when the image has any. vertex_colors=True multiplies the texture by
    the colours catkit_psx_shade bakes. unlit=True exports KHR_materials_unlit,
    so the painted and baked light is all the light there is.
    """
    has_holes = image.get(_PSX_TEXTURE) and np.array(image.pixels[:])[3::4].min() < .5
    cutout = bool(has_holes) if cutout is None else cutout
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    texture.interpolation = "Closest"
    color = texture.outputs["Color"]
    if vertex_colors:
        shade = nodes.new("ShaderNodeVertexColor")
        shade.layer_name = _PSX_SHADE
        multiply = nodes.new("ShaderNodeMix")
        multiply.data_type = "RGBA"
        multiply.blend_type = "MULTIPLY"
        multiply.inputs["Factor"].default_value = 1
        links.new(color, multiply.inputs["A"])
        links.new(shade.outputs["Color"], multiply.inputs["B"])
        color = multiply.outputs["Result"]
    if unlit:
        # Background mixed by the camera ray is the setup Blender exports as unlit.
        output = nodes.get("Material Output")
        nodes.remove(bsdf)
        background = nodes.new("ShaderNodeBackground")
        transparent = nodes.new("ShaderNodeBsdfTransparent")
        ray = nodes.new("ShaderNodeLightPath")
        mix = nodes.new("ShaderNodeMixShader")
        links.new(color, background.inputs["Color"])
        links.new(ray.outputs["Is Camera Ray"], mix.inputs["Fac"])
        links.new(transparent.outputs["BSDF"], mix.inputs[1])
        links.new(background.outputs["Background"], mix.inputs[2])
        links.new(mix.outputs["Shader"], output.inputs["Surface"])
        if cutout:
            raise ValueError("Unlit cutouts do not export; use unlit=False for a cutout material.")
    else:
        links.new(color, bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 1
        bsdf.inputs["Specular IOR Level"].default_value = 0
        if cutout:
            # Alpha rounded to 0 or 1 is what exports as alphaMode MASK.
            rounded = nodes.new("ShaderNodeMath")
            rounded.operation = "ROUND"
            links.new(texture.outputs["Alpha"], rounded.inputs[0])
            links.new(rounded.outputs["Value"], bsdf.inputs["Alpha"])
    if cutout:
        material.use_backface_culling = False
    return material


def _psx_size(image):
    if image is None or not hasattr(image, "size"):
        raise ValueError("Pass the image catkit_psx_material samples (canvas.texture(...)).")
    return image.size[0], image.size[1]


def catkit_psx_uvs(obj, image, texels_per_meter=64, faces=None, layer="UVMap"):
    """Box-project UVs at one texel density so the texture tiles across the
    part at a consistent pixel size, snapped to whole texels.

    Every face takes the texture from the side it faces most. Use one density
    across the model (64 texels per metre is a common PS1-like choice for a
    prop; 32 for big environment pieces), and paint tiling textures for it.
    """
    width, height = _psx_size(image)
    bpy.context.view_layer.update()
    matrix = obj.matrix_world.copy()
    mesh = obj.data
    uv = mesh.uv_layers.get(layer) or mesh.uv_layers.new(name=layer)
    chosen = range(len(mesh.polygons)) if faces is None else faces
    for index in chosen:
        polygon = mesh.polygons[index]
        normal = (matrix.to_3x3() @ polygon.normal).normalized()
        axis = max(range(3), key=lambda k: abs(normal[k]))
        u_axis, v_axis = {0: (1, 2), 1: (0, 2), 2: (0, 1)}[axis]
        flip = -1 if (normal[axis] < 0) != (axis == 1) else 1
        for loop in polygon.loop_indices:
            point = matrix @ mesh.vertices[mesh.loops[loop].vertex_index].co
            u = round(point[u_axis] * flip * texels_per_meter) / width
            v = round(point[v_axis] * texels_per_meter) / height
            uv.data[loop].uv = (u, v)
    return obj


def catkit_psx_fit_uvs(obj, rect, axis="-Y", faces=None, layer="UVMap", image=None):
    """Project faces straight along a world axis so their extent fills one block
    of the texture: a label, a face, a display or a decal painted in an atlas.

    `rect` is (u0, v0, u1, v1), as canvas.uv_rect(x, y, w, h) gives. `axis` is the
    side the block is seen from: "-Y" front, "+Y" back, "+X"/"-X" sides, "+Z"
    top, "-Z" bottom. Only `faces` (indices) move; the default is every face.
    Give the block the faces' shape, or texels stretch; pass `image` for a
    non-square texture so the check knows its shape.
    """
    sign, letter = (-1 if axis.startswith("-") else 1), axis[-1].upper()
    if letter not in "XYZ":
        raise ValueError('axis is "-Y", "+Y", "-X", "+X", "-Z" or "+Z".')
    u_axis, u_sign, v_axis = {
        ("Y", -1): (0, 1, 2), ("Y", 1): (0, -1, 2), ("X", 1): (1, 1, 2), ("X", -1): (1, -1, 2),
        ("Z", 1): (0, 1, 1), ("Z", -1): (0, -1, 1),
    }[(letter, sign)]
    bpy.context.view_layer.update()
    matrix = obj.matrix_world.copy()
    mesh = obj.data
    uv = mesh.uv_layers.get(layer) or mesh.uv_layers.new(name=layer)
    chosen = list(range(len(mesh.polygons)) if faces is None else faces)
    if not chosen:
        raise ValueError("No faces to project.")
    loops = [loop for index in chosen for loop in mesh.polygons[index].loop_indices]
    points = [matrix @ mesh.vertices[mesh.loops[loop].vertex_index].co for loop in loops]
    us = [p[u_axis] * u_sign for p in points]
    vs = [p[v_axis] for p in points]
    u_low, u_span = min(us), (max(us) - min(us)) or 1e-9
    v_low, v_span = min(vs), (max(vs) - min(vs)) or 1e-9
    u0, v0, u1, v1 = rect
    image_aspect = (u1 - u0) / ((v1 - v0) or 1e-9)
    if image is not None:
        image_aspect *= image.size[0] / image.size[1]
    faces_aspect = u_span / v_span
    if abs(math.log(max(image_aspect, 1e-9) / max(faces_aspect, 1e-9))) > math.log(1.25):
        print(f"catkit_psx_fit_uvs: {obj.name}'s faces are {faces_aspect:.2f}:1 but the texture block is "
              f"{image_aspect:.2f}:1, so its pixels stretch; match the block's shape to the faces.")
    for loop, u, v in zip(loops, us, vs):
        uv.data[loop].uv = (u0 + (u - u_low) / u_span * (u1 - u0), v0 + (v - v_low) / v_span * (v1 - v0))
    return obj


def catkit_psx_shade(objects, light=(-.4, -.6, .7), ambient=.6, occlusion=.35, tint="#ffffff"):
    """Bake Gouraud-style light into vertex colours: a sun from `light`, an
    `ambient` floor, and corners darkened where other parts crowd them.

    Materials made with vertex_colors=True multiply their texture by it, so
    shade every object that uses one. Pass one object or a list; occlusion
    looks at all of them together, so crevices between parts darken.
    """
    objects = [objects] if not isinstance(objects, (list, tuple)) else list(objects)
    bpy.context.view_layer.update()
    sun = Vector(light).normalized()
    tint = _psx_rgb(tint)
    verts, polys = [], []
    for obj in objects:
        base = len(verts)
        verts += [obj.matrix_world @ v.co for v in obj.data.vertices]
        polys += [[base + i for i in p.vertices] for p in obj.data.polygons]
    tree = BVHTree.FromPolygons(verts, polys) if polys else None
    size = max((max(v[k] for v in verts) - min(v[k] for v in verts) for k in range(3)), default=1)
    reach = size * .25
    rays = [Vector((math.cos(a) * math.sin(b), math.sin(a) * math.sin(b), math.cos(b)))
            for a in np.linspace(0, math.tau, 6, endpoint=False) for b in (.5, 1.1)]
    for obj in objects:
        mesh = obj.data
        attribute = (mesh.color_attributes.get(_PSX_SHADE)
                     or mesh.color_attributes.new(_PSX_SHADE, "BYTE_COLOR", "CORNER"))
        rotation = obj.matrix_world.to_3x3()
        for polygon in mesh.polygons:
            normal = (rotation @ polygon.normal).normalized()
            light_amount = ambient + (1 - ambient) * max(0.0, normal.dot(sun))
            for loop in polygon.loop_indices:
                point = obj.matrix_world @ mesh.vertices[mesh.loops[loop].vertex_index].co
                blocked = 0
                if tree is not None and occlusion > 0:
                    start = point + normal * size * 1e-3
                    for ray in rays:
                        direction = ray if ray.dot(normal) > 0 else -ray
                        if tree.ray_cast(start, direction, reach)[0] is not None:
                            blocked += 1
                value = light_amount * (1 - occlusion * blocked / len(rays))
                attribute.data[loop].color_srgb = (*(np.clip(tint * value, 0, 1)), 1)
    return objects
