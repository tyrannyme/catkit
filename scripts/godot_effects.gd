@tool
extends Node3D
## CatKit effects v1. +Y up, +Z forward. Velocity and wind use world mm/s.

@export_storage var table: JSON
@export_storage var effect: String
var _enabled := true
var _size := 1000

## Switch off to let particles finish. Switch on to play from the beginning.
@export var playing := true:
	get: return _enabled
	set(value):
		_enabled = value
		if not is_node_ready():
			return
		if value:
			start()
		else:
			stop()
## Size in thousandths. Changing size starts a fresh burst.
@export_range(0, 100000) var size := 1000:
	get: return _size
	set(value):
		_size = clampi(value, 0, 100000)
		if is_node_ready() and playing:
			start()
## Emission in thousandths. Affects new particles only.
@export_range(0, 1000) var amount := 1000
@export var tint := Color.WHITE
@export var wind := Vector3.ZERO
## How fast the mount moves. Births spread along the path this gives, and can inherit it.
@export var velocity := Vector3.ZERO
@export var play_number := 0
## Near the eye, streaks get no wider than this many thousandths of the picture's height.
## 0 is no limit.
@export_range(0, 1000) var streak_width_limit := 25
## The same for ribbons.
@export_range(0, 1000) var ribbon_width_limit := 70
## The same for glows, balls and shards.
@export_range(0, 1000) var body_width_limit := 500

var particles: Array = []
var _sources: Array = []
var _row: Dictionary
var _tick := 0
var _strip := 0
var _running := false
var _seed := 0
var _sphere_shader := Shader.new()
var _time := 0.0
var _factor := 1.0
# Where the mount is on this tick, and where it was drawn last.
var _mount := Transform3D.IDENTITY
var _seen := Transform3D.IDENTITY
var _pool: Array[MeshInstance3D] = []
var _ball := SphereMesh.new()
var _lines := ImmediateMesh.new()
var _chips := ImmediateMesh.new()

func _ready():
	# Lit puffs thin toward the rim. Glows keep their given color at the center.
	_sphere_shader.code = """
shader_type spatial;
render_mode specular_disabled;
uniform vec4 paint : source_color;
uniform bool glow;
uniform bool soft;
void fragment() {
	float facing = max(dot(NORMAL, VIEW), 0.0);
	ALBEDO = glow ? vec3(0.0) : paint.rgb;
	EMISSION = glow ? paint.rgb * (0.8 + 0.2 * facing) : vec3(0.0);
	ALPHA = paint.a * (soft ? facing * facing * facing : 1.0);
}
"""
	_ball.radius = 1
	_ball.height = 2
	_ball.radial_segments = 20
	_ball.rings = 11
	for mesh in [_lines, _chips]:
		var node := _instance(mesh, mesh == _lines)
		node.material_override.vertex_color_use_as_albedo = true
		node.material_override.vertex_color_is_srgb = true
		node.material_override.cull_mode = BaseMaterial3D.CULL_DISABLED
	if playing:
		start()
	else:
		set_process(false)

func _instance(mesh, unlit) -> MeshInstance3D:
	var node := MeshInstance3D.new()
	node.mesh = mesh
	node.top_level = true
	node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	if mesh == _ball:
		var material := ShaderMaterial.new()
		material.shader = _sphere_shader
		node.material_override = material
	else:
		var mat := StandardMaterial3D.new()
		mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		if unlit:
			mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		node.material_override = mat
	add_child(node, false, Node.INTERNAL_MODE_BACK)
	return node

func start(number := play_number, size_per_mille := size):
	_enabled = true
	_size = clampi(size_per_mille, 0, 100000)
	play_number = number
	if not is_inside_tree() or table == null or not table.data.effects.has(effect):
		return
	_factor = size / 1000.0
	_row = table.data.effects[effect]
	_seed = _mix(int(_row.get("seed", 1)), number)
	_tick = 0
	_time = 0
	_strip = 0
	_running = true
	_seen = global_transform
	particles.clear()
	_sources.clear()
	for emitter in _row.emit:
		_sources.append({"credit": 0, "serial": 0, "strip": 0})
	advance()
	_draw()
	set_process(true)

func stop():
	_enabled = false
	_running = false

func _process(delta):
	# Ticks fall between frames, so each gets the mount's place at its own moment.
	var ticks: float = delta * 60.0
	var before := _seen
	_seen = global_transform
	_time += ticks
	while _time >= 1.0:
		_time -= 1.0
		advance(before.interpolate_with(_seen, clampf(1.0 - _time / ticks, 0, 1)))
	_draw()
	if not _running and particles.is_empty():
		set_process(false)

# The same indexed 32-bit samples as CatKit's player.
func _mix(key: int, index: int) -> int:
	var x := (key + (index + 1) * 0x9e3779b9) & 0xffffffff
	x = ((x ^ (x >> 16)) * 0x7feb352d) & 0xffffffff
	x = ((x ^ (x >> 15)) * 0x846ca68b) & 0xffffffff
	return x ^ (x >> 16)

func _sample(key, index, low, high) -> int:
	return int(low) + floori(_mix(key, index) / 4294967296.0 * (high - low + 1))

func _vector(a) -> Vector3:
	return Vector3(a[0], a[1], a[2])

func _pose(p):
	p.center = p.pos
	p.motion = p.vel
	if p.local:
		var axes := _mount.basis.orthonormalized()
		p.center = axes * p.pos + _mount.origin * 1000
		p.carried = velocity
		p.motion = axes * p.vel
		if p.k.get("motion") != "own":
			p.motion += velocity
	else:
		if p.k.get("motion") == "own":
			p.motion -= p.carried
		p.motion += wind * (p.k.get("wind", 0) / 1000.0)

func _keep(p):
	if particles.size() >= 4096:
		return
	particles.append(p)
	var leaves = p.k.get("leaves")
	if leaves and p.age % int(leaves.every) == 0:
		_birth(leaves.kind, _mix(p.key, p.age), p.center, Vector3.ZERO, Vector3.ZERO, false, p.factor, p.child_strip)

func _birth(kind, key, point, speed, carried, local, factor, strip):
	if particles.size() >= 4096:
		return
	var k = table.data.kinds[kind]
	var vary = int(k.get("vary", 0))
	_strip += 1
	var p := {"k": k, "age": 0, "life": _sample(key, 0, k.life[0], k.life[1]),
		"factor": factor * (1.0 + _sample(key, 1, -vary, vary) / 1000.0),
		"pos": point, "vel": speed, "carried": carried, "local": local, "strip": strip, "child_strip": _strip,
		"key": key, "tint": tint}
	_pose(p)
	_keep(p)

func advance(mount := global_transform):
	_mount = mount
	var axes := mount.basis.orthonormalized()
	var previous := particles
	particles = []
	for p in previous:
		var k = p.k
		var up := axes.inverse() * Vector3.UP if p.local else Vector3.UP
		p.vel += up * (k.get("rise", 0) * _factor / 60.0)
		p.vel *= 1.0 - k.get("drag", 0) / 1000.0
		p.carried *= 1.0 - k.get("drag", 0) / 1000.0
		p.pos += p.vel / 60.0
		if not p.local:
			p.pos += wind * (k.get("wind", 0) / 60000.0)
		p.age += 1
		_pose(p)
		if p.age < p.life:
			_keep(p)
		elif k.has("becomes"):
			_birth(k.becomes, _mix(p.key, p.age), p.center, axes * p.vel + velocity if p.local else p.vel, p.carried, false, p.factor, 0)
	if _running:
		var period := int(_row.get("loop", 0))
		var t := _tick % period if period else _tick
		var finished := true
		for i in _sources.size():
			var e = _row.emit[i]
			var s = _sources[i]
			var at := int(e.get("at", 0))
			var duration := int(e.get("for", 0))
			if not amount or (period and not t and (at or duration != period)):
				s.strip = 0
			if t < at + maxi(1, duration):
				finished = false
			var every := int(e.get("every", 1))
			if not amount or t < at or t >= at + maxi(1, duration) or (t - at) % every:
				continue
			# Births of one tick spread back over the mount's path since the last scheduled
			# tick, so a fast mount leaves a line instead of a clump a tick.
			var path := Vector3.ZERO
			if s.strip and duration and e.get("space", "world") != "local":
				path = velocity * (every / 60.0 * (1.0 - e.get("inherit", 0) / 1000.0))
			if not s.strip:
				_strip += 1
				s.strip = _strip
			s.credit += amount * int(e.get("count", 1))
			var births: int = s.credit / 1000
			s.credit %= 1000
			for left in range(births - 1, -1, -1):
				var key := _mix(_mix(_seed, i), s.serial)
				s.serial += 1
				_emit(e, key, axes, s.strip, path * left / births)
		if finished and not period:
			_running = false
	_tick += 1

func _emit(e, key, axes, strip, back):
	var point := _vector(e.get("offset", [0, 0, 0]))
	if e.has("area"):
		for j in 3:
			point[j] += _sample(key, 2+j, -e.area[j], e.area[j])
	point *= _factor
	var axis := _vector(e.get("dir", [0, 1, 0])).normalized()
	var az := _mix(key, 6) * TAU / 4294967296.0
	var c := 1.0 - _mix(key, 5) / 4294967296.0 * (1.0 - cos(deg_to_rad(e.get("spread", 0))))
	var r := sqrt(maxf(0.0, 1.0 - c * c))
	var direction := Quaternion(Vector3.UP, axis) * Vector3(r * cos(az), c, r * sin(az))
	var speed := direction * _factor
	var limits = e.get("speed", [0, 0])
	speed *= _sample(key, 7, limits[0], limits[1])
	var local = e.get("space", "world") == "local"
	var carried: Vector3 = velocity * (e.get("inherit", 0) / 1000.0)
	if not local:
		point = axes * point + _mount.origin * 1000 - back
		speed = axes * speed + carried
	_birth(e.kind, key, point, speed, carried, local, _factor, strip)

func _color(value, birth_tint) -> Color:
	return birth_tint if value == "tint" else Color.html(value)

# The radius in metres that stays within a width on screen.
func _narrow(radius: float, point: Vector3, limit: int, camera: Camera3D) -> float:
	if not limit or camera == null:
		return radius
	var lens := camera.get_camera_projection()
	var deep := 1.0 if camera.projection == Camera3D.PROJECTION_ORTHOGONAL else camera.global_position.distance_to(point)
	return minf(radius, limit / 1000.0 * deep / lens.y.y)

func _draw():
	var camera := get_viewport().get_camera_3d()
	var eye := camera.global_position if camera else global_position + Vector3.BACK * 5
	var used := 0
	var strips := {}
	_lines.clear_surfaces()
	_chips.clear_surfaces()
	var lines := false
	var chips := false
	for p in particles:
		var k = p.k
		var t: float = float(p.age) / p.life
		var u := t
		match k.get("grow", "linear"):
			"early": u = t * (2 - t)
			"late": u = t * t
		var radius: float = lerpf(k.radius[0], k.radius[1], u) * p.factor * 0.001
		var point: Vector3 = p.center * 0.001
		var wide := radius
		var limit := body_width_limit
		match k.shape:
			"streak": limit = streak_width_limit
			"ribbon": limit = ribbon_width_limit
		radius = _narrow(radius, point, limit, camera)
		var f: float = t * (k.colors.size() - 1)
		var i := floori(f)
		var color := _color(k.colors[i], p.tint).lerp(_color(k.colors[i+1], p.tint), f-i)
		if k.get("fade", 0):
			color.a = minf(1, (1-t)*1000/k.fade)
		match k.shape:
			"glow", "ball":
				if used == _pool.size():
					_pool.append(_instance(_ball, false))
				var node := _pool[used]
				used += 1
				node.visible = radius > 0
				node.position = point
				node.scale = Vector3.ONE * maxf(radius, 0.000001)
				node.material_override.set_shader_parameter("paint", color)
				node.material_override.set_shader_parameter("glow", k.shape == "glow")
				node.material_override.set_shader_parameter("soft", k.shape == "ball" and k.get("fade", 0) > 0)
			"shard":
				if not chips:
					_chips.surface_begin(Mesh.PRIMITIVE_TRIANGLES)
					chips = true
				var turn := Basis.from_euler(Vector3(p.age*.14, p.age*.21, p.key%17 + p.age*.1))
				_chips.surface_set_color(color)
				_chips.surface_set_normal(turn.z)
				for corner in [Vector3(-.8,-.45,0), Vector3(.7,-.6,0), Vector3(0,1,0)]:
					_chips.surface_add_vertex(point + turn * corner * radius)
			"ribbon", "streak":
				var ribbon = k.shape == "ribbon"
				var prior = strips.get(p.strip) if ribbon else null
				var tail: Vector3 = prior.point if prior else point - p.motion * (k.get("stretch", 3) / 60000.0)
				var side := (tail-point).cross(eye-point).normalized()
				if prior and side.dot(prior.edge) < 0:
					side = -side
				var edge := side * radius
				if ribbon:
					strips[p.strip] = {"point":point, "edge":edge if prior else Vector3.ZERO, "radius":radius, "color":color}
					if not prior:
						continue
				var last: Vector3 = prior.edge if prior and not prior.edge.is_zero_approx() else side * (prior.radius if prior else _narrow(wide, tail, limit, camera))
				if not lines:
					_lines.surface_begin(Mesh.PRIMITIVE_TRIANGLES)
					lines = true
				var corners := [point-edge, point+edge, tail-last, tail+last]
				for j in [0,1,2,2,1,3]:
					_lines.surface_set_color(prior.color if prior and j >= 2 else color)
					_lines.surface_add_vertex(corners[j])
	if lines:
		_lines.surface_end()
	if chips:
		_chips.surface_end()
	for i in range(used, _pool.size()):
		_pool[i].visible = false
