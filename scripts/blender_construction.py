"""Find where parts cross, stop short of panels or change color at a joint, so review can
look there; injected into CatKit jobs."""

import math

import bpy
import numpy
from mathutils import Matrix, Vector
from mathutils.interpolate import poly_3d_calc
from mathutils.bvhtree import BVHTree
from mathutils.geometry import tessellate_polygon


def _construction_parts(scene):
    """Split evaluated meshes into connected parts in world space."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    parts = []
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            paint = _paint(mesh)
            names = [material.name if material else "" for material in mesh.materials]
            positions = [evaluated.matrix_world @ v.co for v in mesh.vertices]
            # Imported GLBs split vertices at UV and flat-shading seams; weld
            # them so faces share edges and each part stays connected.
            welded = {}
            weld = [welded.setdefault(tuple(round(c, 5) for c in co), index)
                    for index, co in enumerate(positions)]
            parent = list(range(len(positions)))

            def find(i):
                while parent[i] != i:
                    parent[i] = parent[parent[i]]
                    i = parent[i]
                return i

            for edge in mesh.edges:
                a, b = find(weld[edge.vertices[0]]), find(weld[edge.vertices[1]])
                parent[a] = b
            groups = {}
            cutout = {material.name for material in mesh.materials if _cutout(material)}
            # glTF reverses the front-face convention under a mirrored node transform.
            mirrored = evaluated.matrix_world.determinant() < 0
            for polygon in mesh.polygons:
                loop = [weld[i] for i in polygon.vertices]
                if mirrored:
                    loop.reverse()
                    if paint[polygon.index]:
                        paint[polygon.index][1].reverse()
                material = names[polygon.material_index] if polygon.material_index < len(names) else ""
                groups.setdefault(find(loop[0]), []).append((loop, paint[polygon.index], material, polygon.index))
            # Cards, open pieces all on a cutout material, are one part per object: a
            # canopy's leaves are one mass that rests on its branches, not loose pieces.
            cards = [key for key, group in groups.items() if _open_cutout(group, cutout)]
            if len(cards) > 1:
                groups[cards[0]] = [face for key in cards for face in groups.pop(key)]
            for key, group in groups.items():
                polygons = [loop for loop, *_ in group]
                ids = sorted({i for polygon in polygons for i in polygon})
                local = {old: new for new, old in enumerate(ids)}
                verts = [positions[i] for i in ids]
                polys = [[local[i] for i in polygon] for polygon in polygons]
                part = _construction_part(obj.name, verts, polys)
                part["paint"] = [look for _, look, _, _ in group]
                part["material"] = [material for _, _, material, _ in group]
                part["faces"] = [index for *_, index in group]
                part["card"] = key in cards
                parts.append(part)
        finally:
            evaluated.to_mesh_clear()
    return parts


def _cutout(material):
    """A card material from catkit_cutout_material, known by its name. A PS1 atlas with a hole
    or a face patch cuts out too, but on solid pieces that are checked as any other."""
    return bool(material) and material.name.startswith("CatKit cards")


def _open_cutout(group, cutout):
    """Whether a connected piece is a card: every face on a cutout material, with an open edge."""
    if not cutout or any(material not in cutout for _, _, material, _ in group):
        return False
    edges = {}
    for loop, *_ in group:
        for k in range(len(loop)):
            edge = (min(loop[k], loop[k - 1]), max(loop[k], loop[k - 1]))
            edges[edge] = edges.get(edge, 0) + 1
    return any(count == 1 for count in edges.values())


def _base_color(material):
    """The image feeding a material's base color and the UV map it samples."""
    if not material or not material.use_nodes:
        return None
    for link in material.node_tree.links:
        texture = link.from_node
        if link.to_socket.name == "Base Color" and texture.type == "TEX_IMAGE" and texture.image:
            vector = texture.inputs["Vector"]
            source = vector.links[0].from_node if vector.is_linked else None
            return texture.image, source.uv_map if source is not None and source.type == "UVMAP" else ""
    return None


def _paint(mesh):
    """Per polygon, its base-color image and corner UVs, or None when untextured."""
    looks = [_base_color(material) for material in mesh.materials]
    paint = []
    for polygon in mesh.polygons:
        look = looks[polygon.material_index] if polygon.material_index < len(looks) else None
        layer = look and (mesh.uv_layers.get(look[1]) if look[1] else mesh.uv_layers.active)
        paint.append((look[0], [tuple(layer.data[i].uv) for i in polygon.loop_indices]) if layer else None)
    return paint


def _construction_part(name, verts, polys):
    points = numpy.array([tuple(v) for v in verts])
    thin = long = None
    if len(verts) > 3:
        _, axes = numpy.linalg.eigh(numpy.cov(points.T))
        projected = (points - points.mean(0)) @ axes
        dims = sorted((projected.max(0) - projected.min(0)).tolist())
        thin, long = Vector(axes[:, 0].tolist()), Vector(axes[:, 2].tolist())
    else:
        dims = sorted((points.max(0) - points.min(0)).tolist())
    normals = [(verts[p[1]] - verts[p[0]]).cross(verts[p[-1]] - verts[p[0]]).normalized()
               for p in polys]
    edge_faces = {}
    for index, polygon in enumerate(polys):
        for k in range(len(polygon)):
            a, b = polygon[k], polygon[(k + 1) % len(polygon)]
            edge_faces.setdefault((min(a, b), max(a, b)), []).append(index)
    # Rim: open boundaries and real corners, not subdivisions of one curved face.
    rim = {edge for edge, faces in edge_faces.items()
           if len(faces) != 2 or normals[faces[0]].dot(normals[faces[1]]) < .7}
    return {
        "name": name, "verts": verts, "polys": polys, "dims": dims, "rim": rim, "thin": thin, "long": long,
        "normals": normals, "edge_faces": edge_faces,
        "min": Vector(points.min(0).tolist()), "max": Vector(points.max(0).tolist()),
        "bvh": BVHTree.FromPolygons(verts, polys),
    }


def _inside(part, point):
    location, normal, _, distance = part["bvh"].find_nearest(point)
    return location is not None and (distance < 1e-4 or (point - location).dot(normal) < 0)


def _segment_distance(point, a, b):
    ab = b - a
    t = 0 if ab.length_squared < 1e-12 else max(0, min(1, (point - a).dot(ab) / ab.length_squared))
    return (a + ab * t - point).length


def _near_rim(part, point, margin):
    return any(_segment_distance(point, part["verts"][i], part["verts"][j]) < margin
               for i, j in part["rim"])


_DIRECTIONS = [Vector((math.sqrt(1 - z * z) * math.cos(2.39996 * i),
                       math.sqrt(1 - z * z) * math.sin(2.39996 * i), z))
               for i in range(32) for z in [1 - (2 * i + 1) / 32]]


class _Scene:
    """All parts in one BVH, so rays can ignore the parts being inspected."""

    def __init__(self, parts):
        verts, polys, self.owner = [], [], []
        for index, part in enumerate(parts):
            offset = len(verts)
            verts.extend(part["verts"])
            polys.extend([[offset + i for i in polygon] for polygon in part["polys"]])
            self.owner.extend([index] * len(part["polys"]))
        self.bvh = BVHTree.FromPolygons(verts, polys)
        # A ray starts this far off the surface: a millimetre, or less in a model of a few centimetres.
        size = [max(v[k] for v in verts) - min(v[k] for v in verts) for k in range(3)] if verts else [0]
        self.off = min(1e-3, max(size) * 1e-3)

    def clear(self, origin, direction, distance, skip):
        """True when nothing outside skip blocks the ray within distance."""
        origin = origin + direction * self.off
        for _ in range(16):
            hit, _, polygon, travelled = self.bvh.ray_cast(origin, direction, distance)
            if hit is None:
                return True
            if self.owner[polygon] not in skip:
                return False
            origin = hit + direction * self.off
            distance -= travelled + self.off
        return False

    def outside(self, point):
        """True when a quarter of rays toward the sky and horizon escape, so the
        point is not enclosed. Rays toward the ground do not count: models stand
        on it, so an open underside does not make the inside visible."""
        directions = [direction for direction in _DIRECTIONS if direction.z > -.1]
        escaped = sum(self.bvh.ray_cast(point, direction)[0] is None for direction in directions)
        return escaped >= len(directions) / 4


def _crossing(a, b, clearance=.01):
    """Points where part a emerges from panel b's upper face after crossing it, or None."""
    pairs = a["bvh"].overlap(b["bvh"])
    if not pairs:
        return None
    samples = set()
    for polygon in {i for i, _ in pairs}:
        loop = a["polys"][polygon]
        # Points along edges too: a long box has vertices only at its ends.
        for k in range(len(loop)):
            start, end = a["verts"][loop[k]], a["verts"][loop[(k + 1) % len(loop)]]
            samples.update(tuple(start.lerp(end, t / 4)) for t in range(4))
    sides = []
    for sample in samples:
        point = Vector(sample)
        location, normal, _, _ = b["bvh"].find_nearest(point)
        if location is not None and (point - location).dot(normal) > clearance:
            sides.append((location, normal))
    for k, (first, first_normal) in enumerate(sides):
        for second, second_normal in sides[k + 1:]:
            thickness = abs((first - second).dot(first_normal))
            if first_normal.dot(second_normal) < -.7 and b["dims"][1] >= 4 * max(thickness, clearance * .1):
                up = first_normal if first_normal.z >= second_normal.z else second_normal
                points = [location for location, n in sides if n.dot(up) > .7]
                middle = sum(points, Vector()) / len(points)
                # Middle first: the ends of a crossing part often sit inside a post or wall.
                return sorted(points, key=lambda point: (point - middle).length), up
    return None


def _joint(a, b, location):
    """A joint buries b's rim in a (fascia over an edge, a wall top in a floor)
    or cuts b's corner; a piercing crosses b's open face."""
    for i, j in b["rim"]:
        start, end = b["verts"][i], b["verts"][j]
        if _segment_distance(location, start, end) > 2 * a["dims"][1]:
            continue
        if any(_inside(a, start.lerp(end, t / 8)) for t in range(9)):
            return True
    return _near_rim(b, location, .25 * a["dims"][0])


def _camera(everything, points, normal, center, radius, width, skip, distance=None):
    """A point and an unobstructed view direction toward it, or None."""
    distance = distance or min(max(4 * width, radius * .25), radius * .7)
    for location in points:
        outward = Vector(((location - center).x, (location - center).y, 0))
        outward = outward.normalized() if outward.length > 1e-6 else Vector((0, -1, 0))
        for turn in (0, .8, -.8, 1.6, -1.6, 3.14):
            side = Matrix.Rotation(turn, 3, "Z") @ outward
            for facing in (normal, -normal):
                direction = (facing * .7 + side * .7 + Vector((0, 0, .35))).normalized()
                if (everything.clear(location, direction, distance, skip)
                        and everything.outside(location + direction * distance)):
                    return location, direction, distance
    return None


_AXES = [Vector(axis) * sign for axis in ((1, 0, 0), (0, 1, 0), (0, 0, 1)) for sign in (1, -1)]


def _crossings(part, origin, direction, step):
    """How often a ray passes through a part's surface. `step` carries it past each hit, so it
    has to be small beside the part: a fixed one would start the ray inside a small model."""
    count = 0
    for _ in range(64):
        hit = part["bvh"].ray_cast(origin, direction)[0]
        if hit is None:
            break
        count, origin = count + 1, hit + direction * step
    return count


def _outward(part, step):
    """Face normals pointing out of a closed part, whatever its winding."""
    normals = list(part["normals"])
    if all(len(faces) == 2 for faces in part["edge_faces"].values()):
        probe = Vector((.5773, .5774, .5775))
        for index, polygon in enumerate(part["polys"]):
            middle = sum((part["verts"][i] for i in polygon), Vector()) / len(polygon)
            if _crossings(part, middle + normals[index] * step, probe, step) % 2:
                normals[index] = -normals[index]
        return normals, True
    return normals, False


# A slit's sides run along each other, within about 15 degrees. A swept fin's edge leaves the
# body it stands on far faster, and so does a leaf's from the next one: that is their shape.
_SLIT_SPREAD = math.tan(math.radians(15))


def _panel(part):
    return part["thin"] is None or part["dims"][0] <= .5 * part["dims"][1]


def _ends(part, directions):
    """The directions in which a part is meant to reach another: a panel's in its own plane, a
    post's or a beam's along its length. A block or a limb has air beside it in any sound model."""
    if part["thin"] is None:
        return directions
    if _panel(part):
        return [d for d in directions if abs(d.dot(part["thin"])) < .5]
    _, width, length = part["dims"]
    return [d for d in directions if abs(d.dot(part["long"])) > .9] if length >= 1.5 * width else []


def _gaps(parts, everything, radius, big):
    """Places where a panel's edge, or a post's end, stops just short of another part.

    Rays continue each part past its rim, in its own plane, so a wall top finds
    the roof above it while trim laid over a face finds nothing.
    """
    widest, narrowest = radius * .06, max(2e-3, radius * 1e-3)
    found = {}
    for i, b in enumerate(parts):
        # A card's edge is a cut-out outline, not a panel that should meet another.
        if not big(b) or b.get("card"):
            continue
        normals, closed = _outward(b, radius * 1e-4)
        panel = _panel(b)
        heart = sum(b["verts"], Vector()) / len(b["verts"])
        for u, v in b["rim"]:
            start, end = b["verts"][u], b["verts"][v]
            length = (end - start).length
            if length < 1e-6:
                continue
            edge = (end - start) / length
            faces = b["edge_faces"][(min(u, v), max(u, v))]
            directions = [normals[f] for f in faces]
            if len(faces) == 1:
                polygon = b["polys"][faces[0]]
                middle = sum((b["verts"][k] for k in polygon), Vector()) / len(polygon)
                beyond = edge.cross(normals[faces[0]])
                directions = [beyond if beyond.dot(start - middle) > 0 else -beyond]
            directions = _ends(b, directions)
            if not closed:
                directions += [-d for d in directions]
            if not directions:
                continue
            steps = max(2, int(length / (radius * .02)))
            for t in range(steps):
                point = start.lerp(end, (t + .5) / steps)
                for direction in directions:
                    hit, facing, polygon, distance = everything.bvh.ray_cast(point + direction * 1e-4, direction, widest)
                    if hit is None or distance < narrowest or (
                            abs(facing.dot(edge)) > _SLIT_SPREAD * abs(facing.dot(direction))):
                        continue
                    j = everything.owner[polygon]
                    # A point buried in the other part is a joint, not a gap.
                    if j == i or not big(parts[j]) or parts[j].get("card") or all(
                            parts[j]["bvh"].ray_cast(point, axis)[0] is not None for axis in _AXES):
                        continue
                    # So is the end of a limb sunk in a rounder part, as an arm's in its hand: its
                    # rim stands off that part all round.
                    if not panel and _inside(parts[j], heart + direction * (point - heart).dot(direction)):
                        continue
                    # A slit with a surface just behind it, like a window head under
                    # a beam with plaster behind both, is not a hole.
                    middle = point + direction * distance / 2
                    across = b["thin"] if b["thin"] is not None else direction.cross(edge).normalized()
                    # A recessed backing can be much farther away than the thickness
                    # of the trim. Look as far as the narrower panel is wide.
                    reach = max(3 * distance, 2 * b["dims"][0], min(b["dims"][1], parts[j]["dims"][1]))
                    # Start a step back: a frame's rear edge lies on the wall behind it.
                    if any(everything.bvh.ray_cast(middle - across * sign * 1e-3, across * sign, reach)[0] is not None
                           for sign in (1, -1)):
                        continue
                    found.setdefault((i, j), []).append((length / steps, distance, point, direction, edge))
    return found


def _sampler():
    cache = {}

    def sample(image, uv):
        """The color at uv, or None where the texture varies across U, so it is
        painted detail such as wood grain rather than a palette strip."""
        if image.name not in cache:
            width, height = image.size
            pixels = numpy.empty(width * height * 4, dtype=numpy.float32)
            image.pixels.foreach_get(pixels)
            cache[image.name] = pixels.reshape(height, width, 4)
        pixels = cache[image.name]
        height, width = pixels.shape[:2]
        row, column = min(height - 1, int(uv[1] % 1 * height)), min(width - 1, int(uv[0] % 1 * width))
        strip = pixels[row, max(0, column - 1):column + 2, :3]
        return None if numpy.abs(strip - strip[0]).max() > .02 else pixels[row, column, :3]
    return sample


def _color_at(part, face, point, sample):
    """The painted color of a face at a point, or None when unpainted or not a palette strip."""
    look = part["paint"][face]
    if look is None:
        return None
    weights = poly_3d_calc([part["verts"][k] for k in part["polys"][face]], point)
    uv = [sum(w * c[axis] for w, c in zip(weights, look[1])) for axis in (0, 1)]
    return sample(look[0], uv)


def _seams(parts, radius):
    """Joints where touching parts of one palette color show different shades.

    A ramp that restarts on every trim segment reads as banding. Palette atlases
    keep one color per U strip, so equal U with a visible color jump is a seam.
    """
    touch, sample, found = radius * .004, _sampler(), {}
    for i, a in enumerate(parts):
        for j, b in enumerate(parts):
            if i == j or any(a["max"][k] < b["min"][k] - touch or a["min"][k] > b["max"][k] + touch
                             for k in range(3)):
                continue
            for index, polygon in enumerate(a["polys"]):
                look = a["paint"][index]
                if look is None:
                    continue
                for corner, vertex in enumerate(polygon):
                    point = a["verts"][vertex]
                    location, _, face, _ = b["bvh"].find_nearest(point, touch)
                    other = b["paint"][face] if location is not None else None
                    if other is None or other[0] != look[0]:
                        continue
                    weights = poly_3d_calc([b["verts"][k] for k in b["polys"][face]], location)
                    uv = [sum(w * c[axis] for w, c in zip(weights, other[1])) for axis in (0, 1)]
                    if abs(uv[0] - look[1][corner][0]) > 1e-3:
                        continue
                    colors = sample(look[0], look[1][corner]), sample(look[0], uv)
                    if colors[0] is None or colors[1] is None:
                        continue
                    jump = float(numpy.abs(colors[0] - colors[1]).max())
                    if jump > .12:
                        found.setdefault((i, j), []).append((jump, point, a["normals"][index]))
    return found


def _face_samples(corners, spacing, margin, most=500):
    """Points spread over a polygon about spacing apart, so a small overlap is not missed, each
    with how far inside the edges it stays: margin, or less in a triangle too thin for that."""
    points = []
    triangles = [(0, 1, 2)] if len(corners) == 3 else tessellate_polygon([corners])
    for triangle in triangles:
        a, b, c = (corners[k] for k in triangle)
        steps = min(20, max(1, math.ceil(max((b - a).length, (c - a).length) / spacing)))
        sides = (b - c).length, (c - a).length, (a - b).length
        around = sum(sides)
        inner = (b - a).cross(c - a).length / around if around else 0  # the inscribed circle's radius
        if not inner:
            continue
        # Shrinking a triangle about that circle's center moves its three edges in alike.
        inset = min(margin, inner / 2)
        center = (a * sides[0] + b * sides[1] + c * sides[2]) / around
        a, b, c = (corner.lerp(center, inset / inner) for corner in (a, b, c))
        points += [(a + (b - a) * (u / steps) + (c - a) * (v / steps), inset)
                   for u in range(steps + 1) for v in range(steps + 1 - u)]
    # A face without area has none.
    return points[::math.ceil(len(points) / most)] if points else points


# Two surfaces that cross flicker only where they are closer than a depth buffer can tell, a strip
# along the line where they meet. At this slope the strip is a tenth of the model's radius wide,
# and one to three pixels at any distance where a game's depth buffer is that coarse.
_CROSSING_SLOPE = .01


def _parts_ways(a, b, point, normal, other, radius, touch):
    """Whether part b's surface, `other` its normal, leaves part a's within a short step of `point`:
    they cross there and share no patch. Small faces that end before they part still share one."""
    slope = other - normal * other.dot(normal)
    if slope.length <= _CROSSING_SLOPE:
        return False
    slope.normalize()
    for step in (.05, .025, .0125):
        for sign in (1, -1):
            reach = radius * step
            on, _, _, aside = a["bvh"].find_nearest(point + slope * sign * reach, reach)
            # Past the edge of a, or where it turns away.
            if on is None or aside > reach * .2:
                continue
            under, _, _, apart = b["bvh"].find_nearest(on, reach)
            if under is not None and apart > touch and abs((on - under).dot(normal)) > .9 * apart:
                return True
    return False


def _bent(samples):
    """Whether faces that cross go round a bend together, as two tubes of one radius with their
    sides cut differently do: one shape twice, in stripes all the way round."""
    normals = [Vector(normal) for normal in {tuple(round(c, 2) for c in normal) for _, normal, _ in samples}]
    return any(.76 < normal.dot(other) < .996 for k, normal in enumerate(normals) for other in normals[:k])


def _overlaps(parts, everything, radius, matching_paint=False):
    """Faces of two parts lying in one plane and facing the same way, on the
    outside of the model.

    Coincident surfaces flicker in a game engine (z-fighting) and render as black
    patches in a path tracer. Faces pressed back to back face opposite ways and
    are ordinary contact; faces inside an opening, looking at another face, are
    rarely seen and would crowd out the exterior ones. Faces that cross at a small
    angle are left out, see _parts_ways.

    Each sample is a point, the normal there, and the pair of faces: their indices in
    their objects, part i's first, the angle between them in degrees and the distance.
    """
    touch, spacing, found, outward, sample = radius * 5e-4, radius * .01, {}, {}, _sampler()

    def shared(i, j):
        """Samples of part i's faces that lie in one of part j's."""
        a, b, samples, crossing, matching = parts[i], parts[j], [], [], []
        for index, polygon in enumerate(a["polys"]):
            corners, normal = [a["verts"][k] for k in polygon], outward[i][index]
            if any(max(c[k] for c in corners) < b["min"][k] - touch or min(c[k] for c in corners) > b["max"][k] + touch
                   for k in range(3)):
                continue
            for point, inset in _face_samples(corners, spacing, radius * 1e-5):
                location, _, face, distance = b["bvh"].find_nearest(point, touch)
                if location is None or outward[j][face].dot(normal) <= .999:
                    continue
                # Beside b's face, not over it: the two only share an edge or a corner.
                aside = location - point
                if ((aside - outward[j][face] * aside.dot(outward[j][face])).length > inset / 2
                        or everything.bvh.ray_cast(point + normal * touch * 2, normal)[0] is not None):
                    continue
                other = outward[j][face]
                colors = _color_at(a, index, point, sample), _color_at(b, face, location, sample)
                if colors[0] is not None and colors[1] is not None:
                    same = float(numpy.abs(colors[0] - colors[1]).max()) < .06
                else:
                    same = a["material"][index] == b["material"][face] and a["paint"][index] is None
                if same:
                    # Identical paint hides depth flicker. Exactly coincident patches can
                    # still cast black wedges in Cycles, even on a single material.
                    if (not matching_paint or distance > radius * 1e-6 or (normal - other).length > 1e-5):
                        continue
                    into = matching
                else:
                    into = crossing if _parts_ways(a, b, point, normal, other, radius, touch) else samples
                pair = a["faces"][index], b["faces"][face]
                into.append((point, normal, {
                    "faces": pair if i < j else pair[::-1],
                    "angle": math.degrees(normal.angle(other)), "distance": distance,
                    "sameColor": same}))
        return (samples + crossing if _bent(crossing) else samples) or matching

    for i, a in enumerate(parts):
        for j in range(i + 1, len(parts)):
            b = parts[j]
            if any(a["max"][k] < b["min"][k] - touch or a["min"][k] > b["max"][k] + touch for k in range(3)):
                continue
            for part in (i, j):
                if part not in outward:
                    outward[part] = _outward(parts[part], radius * 1e-4)[0]
            # A large face is sampled so far apart that a small one can lie between the points.
            samples = max(shared(i, j), shared(j, i),
                          key=lambda hits: (bool(hits) and not hits[0][2]["sameColor"], len(hits)))
            if samples:
                found[i, j] = samples
    return found


def _openings(parts, radius):
    """Open rims, such as a cuff, a hem or a collar, with another part inside them.

    Looking into one shows what level views hide: a hand floating in a sleeve,
    hips and thighs that do not meet under a skirt, a neck short of its collar.
    """
    found = []
    for i, part in enumerate(parts):
        if part.get("card"):
            continue  # Cards are open everywhere; their outlines are not rims.
        neighbors = {}
        for (a, b), faces in part["edge_faces"].items():
            if len(faces) == 1:
                neighbors.setdefault(a, []).append(b)
                neighbors.setdefault(b, []).append(a)
        seen = set()
        for start in neighbors:
            if start in seen:
                continue
            loop, stack = [], [start]
            while stack:
                vertex = stack.pop()
                if vertex not in seen:
                    seen.add(vertex)
                    loop.append(vertex)
                    stack.extend(neighbors[vertex])
            if len(loop) < 5:
                continue
            points = numpy.array([tuple(part["verts"][v]) for v in loop])
            middle = points.mean(0)
            ring = float(numpy.linalg.norm(points - middle, axis=1).mean())
            if ring < radius * .02:
                continue
            normal = numpy.linalg.eigh(numpy.cov(points.T))[1][:, 0]
            # The part extends to one side of a tube's or skirt's rim; a flat
            # outline, like a hair lock's, lies around its own middle.
            depth = float((numpy.array([tuple(v) for v in part["verts"]]).mean(0) - middle) @ normal)
            if abs(depth) < .3 * ring:
                continue
            middle = Vector(middle.tolist())
            outward = Vector((-normal if depth > 0 else normal).tolist())
            for j, other in enumerate(parts):
                if j == i or any(other["max"][k] < middle[k] - ring or other["min"][k] > middle[k] + ring
                                 for k in range(3)):
                    continue
                nearest = other["bvh"].find_nearest(middle)[0]
                # A rim buried in the other part, like a post's top in its cap, opens on nothing.
                buried = sum(_inside(other, part["verts"][v]) for v in loop) > len(loop) / 2
                if nearest is not None and (nearest - middle).length < ring * .9 and not buried:
                    found.append((i, j, middle, outward, ring))
    return found


def _opening_camera(everything, middle, outward, ring, inner, radius):
    """Look into the rim from outside, past the part inside it."""
    distance = min(max(ring * 4, radius * .35), radius * .6)
    side = outward.orthogonal().normalized()
    for turn in (.35, -.35, .7, -.7, 0):
        for spin in (0, 1.57, 3.14, 4.71):
            tilt = Matrix.Rotation(spin, 3, outward) @ side
            direction = (outward * math.cos(turn) + tilt * math.sin(turn)).normalized()
            if (everything.clear(middle, direction, distance, {inner})
                    and everything.outside(middle + direction * distance)):
                return middle, direction, distance
    return None


def _gap_camera(everything, samples, center, radius, ground):
    """Look along the slit between the panels, so the camera sees into the gap,
    never from below the model's base."""
    distance = radius * .3
    for _, width, point, normal, edge in samples:
        middle = point + normal * width / 2
        across = normal.cross(edge).normalized()
        across = across if across.dot(middle - center) >= 0 else -across
        for sign in (1, -1):
            for turn in (0, .5, -.5, 1, -1):
                for tilt in (0, .15, -.15):
                    direction = (across * sign * math.cos(turn) + edge * math.sin(turn) + normal * tilt).normalized()
                    camera = middle + direction * distance
                    if (camera.z >= ground and everything.clear(middle, direction, distance, set())
                            and everything.outside(camera)):
                        return middle, direction, distance
    return None


def _finding_spots(everything, findings, center, radius):
    """A close-up of each place an automatic check named, as near as its piece is small."""
    spots = []
    for finding in findings:
        at = Vector(finding["at"])
        location, normal, _, _ = everything.bvh.find_nearest(at)
        if location is None:
            continue
        near = max(radius * .02, min(finding.get("size") or radius * .1, radius * .25))
        offset = normal * radius * .002
        # Two looks: at the place itself, then past whatever stands close in front of it.
        for distance in (near * 1.6, near * .6):
            view = _camera(everything, [at + offset, at - offset], normal, center, radius, 0, set(), distance)
            if view:
                break
        if view is None:
            continue
        point, direction, distance = view
        spots.append({
            "location": [round(c, 5) for c in point],
            "camera": [round(c, 5) for c in point + direction * distance],
            "parts": finding["parts"], "kind": finding["kind"], "finding": finding["finding"],
        })
    return spots


def catkit_contact_hotspots(scene, limit=9, findings=()):
    """Pick up to limit places where parts cross or stop short of panels, with a
    clear camera for each. The places findings name come first.

    Geometry only chooses where to look. A purlin through a roof and a chimney
    rising through it are both crossings; the reviewer judges the close-up.
    Open rims with another part inside, such as a sleeve cuff around a hand or
    a hem over the legs, come first, then parts rising through a panel, visible gaps such as a gable
    short of a curved roof, coincident faces that z-fight, color seams where a
    palette ramp restarts between touching parts, other piercings, and junctions such as walls meeting a roof.
    """
    parts = _construction_parts(scene)
    if not parts:
        return []
    low = Vector([min(p["min"][k] for p in parts) for k in range(3)])
    high = Vector([max(p["max"][k] for p in parts) for k in range(3)])
    center, radius = (low + high) / 2, max((high - low).length / 2, 1e-3)
    everything = _Scene(parts)
    # A centimetre, or less in a model of a few centimetres.
    clearance = min(.01, radius * .02)
    named = _finding_spots(everything, findings, center, radius)[:limit]
    candidates = []
    for i, a in enumerate(parts):
        for j, b in enumerate(parts):
            if i == j or any(a["max"][k] < b["min"][k] - clearance or a["min"][k] > b["max"][k] + clearance
                             for k in range(3)):
                continue
            crossing = _crossing(a, b, clearance)
            if crossing is None:
                continue
            points, normal = crossing
            joint = _joint(a, b, points[0])
            kind = "junction" if joint else "crossing"
            candidates.append(((0 if joint else 2) + (normal.z > .5), a["dims"][2], i, j, kind, (points, normal)))
    big = lambda part: part["dims"][1] >= .15 * radius
    for (i, j), samples in _gaps(parts, everything, radius, big).items():
        widths = [sample[1] for sample in samples]
        # Evenly spaced matching boards, like crate slats, leave their gaps on purpose.
        if (all(abs(x - y) <= .15 * max(x, y) for x, y in zip(parts[i]["dims"], parts[j]["dims"]))
                and max(widths) - min(widths) <= .2 * max(widths)):
            continue
        samples.sort(key=lambda sample: -sample[1])
        candidates.append((2.5, sum(sample[0] for sample in samples), i, j, "gap", samples))
    for (i, j), samples in _overlaps(parts, everything, radius).items():
        candidates.append((2.45, len(samples), i, j, "overlap", samples))  # more samples, more area
    for (i, j), samples in _seams(parts, radius).items():
        samples.sort(key=lambda sample: -sample[0])
        # Banding shows most along long trim runs, so weigh the jump by their length.
        weight = samples[0][0] * (parts[i]["dims"][2] + parts[j]["dims"][2])
        candidates.append((2.4, weight, i, j, "seam", samples))
    for i, j, middle, outward, ring in _openings(parts, radius):
        candidates.append((3.5, ring, i, j, "opening", (middle, outward, ring)))
    candidates.sort(key=lambda item: (-item[0], -item[1]))
    chosen = [{**spot, "panel": None} for spot in named]
    for _, _, i, j, kind, found in candidates:
        if len(chosen) >= limit:
            break
        if kind == "gap":
            first = found[0][2] + found[0][3] * found[0][1] / 2
        elif kind == "seam":
            first = found[0][1]
        elif kind == "overlap":
            first = found[0][0]
        elif kind == "opening":
            first = found[0]
        else:
            points, normal = found
            first = points[0]
        if any((first - Vector(spot["location"])).length < radius * .12 for spot in chosen):
            continue
        # Two looks per panel and kind, so one long defect cannot crowd out the rest of the model.
        if sum(spot["panel"] == j and spot["kind"] == kind for spot in chosen) >= 2:
            continue
        # One or two seams or overlaps show the pattern; more would hide other defects.
        if kind in ("seam", "overlap") and sum(spot["kind"] == kind for spot in chosen) >= 2:
            continue
        # Openings come first; three leave room for the other kinds.
        if kind == "opening" and sum(spot["kind"] == kind for spot in chosen) >= 3:
            continue
        if kind == "opening":
            view = _opening_camera(everything, *found, j, radius)
        elif kind == "gap":
            view = _gap_camera(everything, found[:6], center, radius, low.z)
        elif kind == "overlap":
            offset = radius * .002
            points = [point + normal * offset for point, normal, _ in found[:3]]
            view = _camera(everything, points, found[0][1], center, radius, radius * .03, set())
        elif kind == "seam":
            # Stand just off the painted face, on whichever side is outside.
            offset = radius * .002
            points = [point + normal * side * offset for _, point, normal in found[:3] for side in (1, -1)]
            view = _camera(everything, points, found[0][2], center, radius, radius * .03, set())
        else:
            view = _camera(everything, points[:6], normal, center, radius, parts[i]["dims"][1], {i, j})
        if view is None:
            continue
        location, direction, distance = view
        chosen.append({
            "location": [round(c, 5) for c in location],
            "camera": [round(c, 5) for c in location + direction * distance],
            "parts": [parts[i]["name"], parts[j]["name"]],
            "kind": kind,
            **({"gap": round(found[0][1], 4)} if kind == "gap" else {}),
            "panel": j,
        })
    for spot in chosen:
        del spot["panel"]
    return chosen
