# Measures GLB and FBX pieces as Godot imports them, and plays their animation
# clips. CatKit applies the pack rules.
#
# Usage: godot --headless --path PROJECT --script godot_pack_check.gd -- INPUT OUTPUT
# INPUT is {"pieces": [{"id": ..., "file": ...}], "shared": [{"id": ..., "source": ...}]}.
# OUTPUT receives {"pieces": one measurement per piece, in metres and square metres, in
# Godot's Y-up space; "shared": for each shared pair, how the source piece's clips play
# on the piece with that id}.
extends SceneTree

# Times sampled across each clip, as fractions of its length.
const CLIP_SAMPLES := 12
# The bones of the standard humanoid whose position tracks carry the body: engines keep
# these when they retarget, scaled to the character, and drop the rest.
const CARRIERS := ["Root", "Hips"]


# Collects errors Godot reports while the current piece imports.
class ErrorLog extends Logger:
	var mutex := Mutex.new()
	var errors: Array[String] = []

	func _log_error(_function: String, _file: String, _line: int, code: String, rationale: String,
			_editor_notify: bool, error_type: int, _script_backtraces: Array[ScriptBacktrace]) -> void:
		if error_type == ERROR_TYPE_WARNING:
			return
		mutex.lock()
		errors.append(rationale if rationale else code)
		mutex.unlock()

	func take() -> Array[String]:
		mutex.lock()
		var taken := errors
		errors = []
		mutex.unlock()
		return taken


# Runs on the first frame: before it, the root is not in the tree, and posed
# parts have no global transforms.
func _process(_delta: float) -> bool:
	var args := OS.get_cmdline_user_args()
	var input: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var error_log := ErrorLog.new()
	OS.add_logger(error_log)
	var results: Array = []
	var files := {}
	for piece: Dictionary in input.pieces:
		files[piece.id] = piece.file
		results.append(_measure(piece, error_log))
	var shared: Array = []
	for pair: Dictionary in input.get("shared", []):
		shared.append(_shared(pair, files, error_log))
	var output := FileAccess.open(args[1], FileAccess.WRITE)
	output.store_string(JSON.stringify({"pieces": results, "shared": shared}))
	output.close()
	quit()
	return true


# Imports a GLB or FBX as a scene, with the errors Godot reported doing so.
func _import(file: String, error_log: ErrorLog) -> Dictionary:
	var fbx: bool = file.get_extension().to_lower() == "fbx"
	var document: GLTFDocument = FBXDocument.new() if fbx else GLTFDocument.new()
	var state: GLTFState = FBXState.new() if fbx else GLTFState.new()
	var status := document.append_from_file(file, state)
	var root: Node = document.generate_scene(state) if status == OK else null
	var errors := error_log.take()
	if status != OK and errors.is_empty():
		errors.append("Godot could not import the file: %s" % error_string(status))
	if root != null:
		for part: Node3D in root.find_children("*", "Node3D", true, false):
			part.set_meta("rest", part.transform)
	return {"root": root, "errors": errors}


func _measure(piece: Dictionary, error_log: ErrorLog) -> Dictionary:
	var result := {"id": piece.id, "importErrors": []}
	var imported := _import(piece.file, error_log)
	var root: Node = imported.root
	result.importErrors = imported.errors
	if root != null:
		result.rootName = String(root.name)
	if root == null:
		return result

	# In the tree, so jointed parts follow their skeleton and clips can play.
	get_root().add_child(root)
	_pose(root)
	for spot in piece.get("spots", []):
		var mount := root.find_child(spot.name, true, false) as Node3D
		var p: Array = spot.position
		var q: Array = spot.rotation
		if mount == null:
			result.importErrors.append("Missing spot " + spot.name)
		elif mount.global_position.distance_to(Vector3(p[0], p[1], p[2])) > 0.002 or mount.global_basis.get_rotation_quaternion().angle_to(Quaternion(q[0], q[1], q[2], q[3])) > deg_to_rad(0.5):
			result.importErrors.append("Spot moved or turned: " + spot.name)
	var stats := {"triangles": 0, "materials": {}, "points": PackedVector3Array()}
	_walk(root, stats)
	result.triangles = stats.triangles
	result.materials = stats.materials.size()
	var followers: Array = []
	result.collision = _collision(root, followers)
	result.clips = _play_clips(root, error_log, followers)
	get_root().remove_child(root)
	root.free()
	var points: PackedVector3Array = stats.points
	if points.is_empty():
		return result
	var low := points[0]
	var high := points[0]
	for point in points:
		low = low.min(point)
		high = high.max(point)
	result.min = [low.x, low.y, low.z]
	result.max = [high.x, high.y, high.z]
	# Contact area on the ground, and the largest a side would have if the piece rested on it.
	result.baseSupport = _support(points, low, high, 1, low)
	result.sideSupport = maxf(
		maxf(_support(points, low, high, 0, low), _support(points, low, high, 0, high)),
		maxf(_support(points, low, high, 2, low), _support(points, low, high, 2, high)))
	return result


# The collision shapes Godot imported at rest, each with the body it is on, and the
# box around them all. A shape on a body below a part, or on a skinned piece's kinematic
# body, joins `followers`, to be measured against its part while the clips play.
func _collision(root: Node, followers: Array) -> Dictionary:
	var shapes: Array = []
	var bounds := AABB()
	for node: CollisionShape3D in root.find_children("*", "CollisionShape3D", true, false):
		if node.shape == null:
			continue
		var box := node.global_transform * node.shape.get_debug_mesh().get_aabb()
		bounds = box if shapes.is_empty() else bounds.merge(box)
		var entry := {"class": node.shape.get_class(), "body": node.get_parent().get_class()}
		shapes.append(entry)
		var body := node.get_parent()
		if body is AnimatableBody3D or body.get_parent() != root:
			entry.min = [box.position.x, box.position.y, box.position.z]
			entry.max = [box.end.x, box.end.y, box.end.z]
			followers.append(_follower(root, node, entry))
	var low := bounds.position
	var high := bounds.end
	return {"shapes": shapes, "min": [low.x, low.y, low.z], "max": [high.x, high.y, high.z]}


# A moving shape and the part it should follow. CatKit names the body "<part>
# collision", so the part is found by that name wherever Godot put it; a body named
# otherwise follows its parent when that is a mesh, else the first mesh beside it.
func _follower(root: Node, shape: CollisionShape3D, entry: Dictionary) -> Dictionary:
	var body := shape.get_parent()
	var named := String(body.name).trim_suffix(" collision")
	var part: Node3D = null
	if named != String(body.name):
		part = root.find_child(named, true, false) as Node3D
	if part == null:
		part = body.get_parent() as Node3D
		if not part is MeshInstance3D:
			for sibling in part.get_children():
				if sibling is MeshInstance3D:
					part = sibling
					break
	entry.part = String(part.name)
	entry.drift = {"move": 0.0, "turn": 0.0, "clip": ""}
	return {"shape": shape, "part": part, "entry": entry,
		"relative": part.global_transform.affine_inverse() * _simulated(shape)}


# Where physics has a shape, which is what others bump into: a body that syncs to physics
# stays behind there when its parent moves, though its node goes along.
func _simulated(shape: CollisionShape3D) -> Transform3D:
	var body := shape.get_parent() as PhysicsBody3D
	body.force_update_transform()
	var state: Transform3D = PhysicsServer3D.body_get_state(body.get_rid(), PhysicsServer3D.BODY_STATE_TRANSFORM)
	return state * shape.transform


# How far a moving shape has strayed from its part at rest, and in which clip.
func _follow(follower: Dictionary, clip: String) -> void:
	var shape: CollisionShape3D = follower.shape
	var part: Node3D = follower.part
	var entry: Dictionary = follower.entry
	# A part scaled to nothing has no place to compare with.
	if absf(part.global_transform.basis.determinant()) < 1e-9:
		return
	var drift := _distance(follower.relative, part.global_transform.affine_inverse() * _simulated(shape))
	if drift.x > entry.drift.move or drift.y > entry.drift.turn:
		entry.drift = {"move": maxf(drift.x, entry.drift.move), "turn": maxf(drift.y, entry.drift.turn), "clip": clip}


# Metres between two transforms' origins, and degrees between their turns.
func _distance(before: Transform3D, now: Transform3D) -> Vector2:
	var turn := (before.basis.orthonormalized().inverse() * now.basis.orthonormalized()).get_rotation_quaternion()
	return Vector2(now.origin.distance_to(before.origin), rad_to_deg(turn.get_angle()))


func _walk(node: Node, stats: Dictionary, count := true) -> void:
	if node is MeshInstance3D and (node as MeshInstance3D).mesh:
		var instance := node as MeshInstance3D
		var transform := instance.global_transform
		var mesh := instance.mesh
		for surface in mesh.get_surface_count():
			var arrays := mesh.surface_get_arrays(surface)
			var vertices: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
			var indices: Variant = arrays[Mesh.ARRAY_INDEX]
			var indexed: int = indices.size() if indices else vertices.size()
			if count:
				match mesh.surface_get_primitive_type(surface):
					Mesh.PRIMITIVE_TRIANGLES:
						stats.triangles += indexed / 3
					Mesh.PRIMITIVE_TRIANGLE_STRIP:
						stats.triangles += maxi(indexed - 2, 0)
				var material := instance.get_active_material(surface)
				if material:
					stats.materials[material.get_instance_id()] = true
			var skinning := _skinning(instance)
			if skinning.is_empty():
				for vertex in vertices:
					stats.points.append(transform * vertex)
			else:
				_skinned_points(vertices, arrays, skinning, stats.points)
	for child in node.get_children():
		_walk(child, stats, count)


# Each skin bind's current transform from mesh space to world space, or nothing
# when the mesh is not skinned.
func _skinning(instance: MeshInstance3D) -> Array[Transform3D]:
	var binds: Array[Transform3D] = []
	var skeleton := instance.get_node_or_null(instance.skeleton) as Skeleton3D
	if instance.skin == null or skeleton == null:
		return binds
	for bind in instance.skin.get_bind_count():
		var bone := instance.skin.get_bind_bone(bind)
		if bone < 0:
			bone = skeleton.find_bone(instance.skin.get_bind_name(bind))
		binds.append(skeleton.global_transform * skeleton.get_bone_global_pose(bone) * instance.skin.get_bind_pose(bind))
	return binds


# Where a skinned surface's vertices are in the current pose.
func _skinned_points(vertices: PackedVector3Array, arrays: Array, binds: Array[Transform3D], points: PackedVector3Array) -> void:
	var bones: PackedInt32Array = arrays[Mesh.ARRAY_BONES]
	var weights: PackedFloat32Array = arrays[Mesh.ARRAY_WEIGHTS]
	var influences := bones.size() / maxi(vertices.size(), 1)
	for index in vertices.size():
		var point := Vector3.ZERO
		for slot in influences:
			var weight := weights[index * influences + slot]
			if weight > 0.0:
				point += binds[bones[index * influences + slot]] * vertices[index] * weight
		points.append(point)


# Applies the current skeleton poses to the parts attached to their bones.
func _pose(root: Node) -> void:
	for skeleton: Skeleton3D in root.find_children("*", "Skeleton3D", true, false):
		skeleton.force_update_all_bone_transforms()
	for attachment: BoneAttachment3D in root.find_children("*", "BoneAttachment3D", true, false):
		attachment.on_skeleton_update()


# Where each rigid part and each skeleton bone is.
func _part_poses(root: Node) -> Dictionary:
	var poses := {}
	for part: MeshInstance3D in root.find_children("*", "MeshInstance3D", true, false):
		poses[part] = part.global_transform
	for skeleton: Skeleton3D in root.find_children("*", "Skeleton3D", true, false):
		for bone in skeleton.get_bone_count():
			poses["%s/%d" % [skeleton.get_instance_id(), bone]] = skeleton.global_transform * skeleton.get_bone_global_pose(bone)
	return poses


# The highest blend shape weight on any mesh: how far a clip takes an expression.
func _expression_peak(root: Node) -> float:
	var peak := 0.0
	for part: MeshInstance3D in root.find_children("*", "MeshInstance3D", true, false):
		if part.mesh == null:
			continue
		for shape in part.get_blend_shape_count():
			peak = maxf(peak, absf(part.get_blend_shape_value(shape)))
	return peak


# A part or bone no track of a clip moves stays at rest, as glTF means.
func _rest_parts(root: Node) -> void:
	for part: Node3D in root.find_children("*", "Node3D", true, false):
		if part.has_meta("rest"):
			part.transform = part.get_meta("rest")
	for skeleton: Skeleton3D in root.find_children("*", "Skeleton3D", true, false):
		skeleton.reset_bone_poses()


func _rest_expressions(root: Node) -> void:
	for part: MeshInstance3D in root.find_children("*", "MeshInstance3D", true, false):
		if part.mesh == null:
			continue
		for shape in part.get_blend_shape_count():
			part.set_blend_shape_value(shape, 0.0)


# Plays each clip from start to end and reports how far its parts and bones move
# from the pose before it, and the lowest point it reaches. Each sample also
# measures the moving collision shapes against their parts.
func _play_clips(root: Node, error_log: ErrorLog, followers: Array) -> Array:
	var clips: Array = []
	var players := root.find_children("*", "AnimationPlayer", true, false)
	if players.is_empty():
		return clips
	var player := players[0] as AnimationPlayer
	var rest := _part_poses(root)
	for name in player.get_animation_list():
		var animation := player.get_animation(name)
		var clip := {"name": String(name), "seconds": animation.length, "tracks": animation.get_track_count(),
			"move": 0.0, "turn": 0.0, "lowest": INF, "expression": 0.0, "rootTravel": 0.0, "errors": []}
		var start := Vector3.ZERO
		# Stopping a clip leaves its weights, parts and bones where they are, which would count
		# for this one: Godot drops a clip's tracks that only hold a part at rest.
		_rest_expressions(root)
		_rest_parts(root)
		player.play(name)
		for sample in CLIP_SAMPLES + 1:
			player.seek(animation.length * sample / CLIP_SAMPLES, true)
			_pose(root)
			for follower: Dictionary in followers:
				_follow(follower, String(name))
			clip.expression = maxf(clip.expression, _expression_peak(root))
			var poses := _part_poses(root)
			var carrier := _root_position(root)
			if sample == 0:
				start = carrier
			elif sample == CLIP_SAMPLES:
				clip.rootTravel = carrier.distance_to(start)
			for part in rest:
				var now: Transform3D = poses[part]
				var before: Transform3D = rest[part]
				clip.move = maxf(clip.move, now.origin.distance_to(before.origin))
				var turn := (before.basis.orthonormalized().inverse() * now.basis.orthonormalized()).get_rotation_quaternion()
				clip.turn = maxf(clip.turn, rad_to_deg(turn.get_angle()))
			var stats := {"points": PackedVector3Array()}
			_walk(root, stats, false)
			for point in stats.points:
				clip.lowest = minf(clip.lowest, point.y)
		player.stop()
		clip.errors = error_log.take()
		clips.append(clip)
	player.stop(true)
	_pose(root)
	return clips


# Where the standard humanoid's Root bone is, which root-motion clips carry along.
func _root_position(root: Node) -> Vector3:
	var skeleton := _skeleton(root)
	var bone := skeleton.find_bone("Root") if skeleton else -1
	return skeleton.global_transform * skeleton.get_bone_global_pose(bone).origin if bone >= 0 else Vector3.ZERO


func _skeleton(root: Node) -> Skeleton3D:
	var skeletons := root.find_children("*", "Skeleton3D", true, false)
	return skeletons[0] if not skeletons.is_empty() else null


# Plays the source piece's clips on the piece `pair.id`, as an engine shares clips between
# characters on one humanoid skeleton: each bone's rotation as the clip keys it, and only
# Root's and Hips' positions, scaled by the ratio of the two characters' hip heights. Reports
# bones the two don't share, bones whose rest differs, and for each clip both have, how far
# its lowest point strays from where the piece's own version of the clip puts it.
func _shared(pair: Dictionary, files: Dictionary, error_log: ErrorLog) -> Dictionary:
	var result := {"id": pair.id, "source": pair.source, "missing": [], "parents": [], "rest": [],
		"clips": [], "errors": []}
	var target: Node = _import(files[pair.id], error_log).root
	var source: Node = _import(files[pair.source], error_log).root
	error_log.take()
	if target == null or source == null:
		result.errors.append("Godot could not import both pieces.")
		for node: Node in [target, source]:
			if node:
				node.free()
		return result
	get_root().add_child(target)
	get_root().add_child(source)
	_pose(target)
	_pose(source)
	var skeleton := _skeleton(target)
	var from := _skeleton(source)
	var players := target.find_children("*", "AnimationPlayer", true, false)
	var sources := source.find_children("*", "AnimationPlayer", true, false)
	if skeleton == null or from == null or players.is_empty() or sources.is_empty():
		result.errors.append("Both pieces need a skeleton and clips.")
	else:
		for bone in from.get_bone_count():
			var name := from.get_bone_name(bone)
			var mine := skeleton.find_bone(name)
			if mine < 0:
				result.missing.append(name)
				continue
			var parent := from.get_bone_parent(bone)
			var own_parent := skeleton.get_bone_parent(mine)
			if (from.get_bone_name(parent) if parent >= 0 else "") != (skeleton.get_bone_name(own_parent) if own_parent >= 0 else ""):
				result.parents.append(name)
			var turn := (from.get_bone_global_rest(bone).basis.orthonormalized().inverse()
				* skeleton.get_bone_global_rest(mine).basis.orthonormalized()).get_rotation_quaternion()
			if rad_to_deg(turn.get_angle()) > 1.0:
				result.rest.append({"bone": name, "degrees": rad_to_deg(turn.get_angle())})
		_play_shared(players[0], sources[0], skeleton, from, result)
	result.errors.append_array(error_log.take())
	get_root().remove_child(target)
	get_root().remove_child(source)
	target.free()
	source.free()
	return result


func _play_shared(player: AnimationPlayer, source_player: AnimationPlayer, skeleton: Skeleton3D,
		from: Skeleton3D, result: Dictionary) -> void:
	var target_root := player.get_node(player.root_node)
	var path := String(target_root.get_path_to(skeleton))
	var hips := skeleton.find_bone("Hips")
	var source_hips := from.find_bone("Hips")
	var scale := 1.0
	if hips >= 0 and source_hips >= 0 and from.get_bone_global_rest(source_hips).origin.y > 0.0:
		scale = skeleton.get_bone_global_rest(hips).origin.y / from.get_bone_global_rest(source_hips).origin.y
	var library := AnimationLibrary.new()
	var names: Array[String] = []
	for name in source_player.get_animation_list():
		if not player.has_animation(name):
			continue
		var animation: Animation = source_player.get_animation(name).duplicate(true)
		var unbound: Array[String] = []
		for track in range(animation.get_track_count() - 1, -1, -1):
			var bone := String(animation.track_get_path(track).get_concatenated_subnames())
			var kind := animation.track_get_type(track)
			var bone_track := kind in [Animation.TYPE_POSITION_3D, Animation.TYPE_ROTATION_3D, Animation.TYPE_SCALE_3D] \
				and from.find_bone(bone) >= 0
			if not bone_track or (kind == Animation.TYPE_POSITION_3D and bone not in CARRIERS):
				animation.remove_track(track)
				continue
			if skeleton.find_bone(bone) < 0:
				unbound.append(bone)
				animation.remove_track(track)
				continue
			animation.track_set_path(track, NodePath("%s:%s" % [path, bone]))
			if kind == Animation.TYPE_POSITION_3D:
				for key in animation.track_get_key_count(track):
					animation.track_set_key_value(track, key, animation.track_get_key_value(track, key) * scale)
		library.add_animation(name, animation)
		names.append(name)
		result.clips.append({"name": name, "unbound": unbound, "lowest": INF, "groundDifference": 0.0})
	player.add_animation_library("catkit_shared", library)
	var target_root_node := player.get_node(player.root_node)
	for clip: Dictionary in result.clips:
		var own := _lowest_points(player, clip.name, target_root_node)
		var shared := _lowest_points(player, "catkit_shared/" + clip.name, target_root_node)
		for sample in own.size():
			clip.lowest = minf(clip.lowest, shared[sample])
			clip.groundDifference = maxf(clip.groundDifference, absf(shared[sample] - own[sample]))
	player.stop(true)


# The lowest point of the piece at each sample of a clip.
func _lowest_points(player: AnimationPlayer, name: String, root: Node) -> PackedFloat32Array:
	var lows := PackedFloat32Array()
	var animation := player.get_animation(name)
	_rest_parts(root)
	player.play(name)
	for sample in CLIP_SAMPLES + 1:
		player.seek(animation.length * sample / CLIP_SAMPLES, true)
		_pose(root)
		var stats := {"points": PackedVector3Array()}
		_walk(root, stats, false)
		var low := INF
		for point in stats.points:
			low = minf(low, point.y)
		lows.append(low)
	player.stop()
	return lows


# Area of the convex outline of the points on one face of the bounding box. The
# band is 1% of the box along that axis, at least 1 cm.
func _support(points: PackedVector3Array, low: Vector3, high: Vector3, axis: int, face: Vector3) -> float:
	var band := maxf(0.01, (high[axis] - low[axis]) * 0.01)
	var u := (axis + 1) % 3
	var v := (axis + 2) % 3
	var unique := {}
	for point in points:
		if absf(point[axis] - face[axis]) <= band:
			unique[Vector2(point[u], point[v]).snappedf(0.001)] = true
	return _hull_area(unique.keys())


# Andrew's monotone chain.
func _hull_area(points: Array) -> float:
	if points.size() < 3:
		return 0.0
	points.sort_custom(func(a: Vector2, b: Vector2) -> bool: return a.x < b.x or (a.x == b.x and a.y < b.y))
	var hull: Array[Vector2] = []
	for pass_index in 2:
		var start := hull.size()
		if pass_index == 1:
			points.reverse()
		for point: Vector2 in points:
			while hull.size() >= start + 2 and (hull[-1] - hull[-2]).cross(point - hull[-2]) <= 0:
				hull.pop_back()
			hull.append(point)
		hull.pop_back()
	var area := 0.0
	for index in hull.size():
		area += hull[index].cross(hull[(index + 1) % hull.size()])
	return absf(area) / 2.0
