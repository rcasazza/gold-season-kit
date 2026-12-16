extends Node2D
## The round: collect gold nuggets for a fixed time, then submit the total once and open
## the season panel. Physics nodes are built in code; everything is drawn in _draw.

signal round_finished(gold: int)
signal submit_done(result: Dictionary)

const SPEED := 220.0
const BOT_STUCK_TIME := 0.5
const BOT_STUCK_DISTANCE := 10.0
const BOT_WANDER_TIME := 0.7
const PANEL_DELAY := 2.0

const COLOR_GROUND := Color("#3d5a3a")
const COLOR_TREE := Color("#1f7a33")
const COLOR_BOULDER := Color("#7d7d7d")
const COLOR_GOLD := Color("#f2c230")
const COLOR_PLAYER := Color("#e8eef2")

var rules: RoundRules
var rng := RandomNumberGenerator.new()
var autoplay := false
var player: CharacterBody2D
## id -> Area2D
var nuggets := {}
var finished := false
var submit_result := {}

var hud: Label
var overlay: PanelContainer
var result_label: Label
var status_label: Label
var retry_button: Button
var season_button: Button
var menu_button: Button

var _submitting := false
var _left := false
var _bot_target := -1
var _bot_check_pos := Vector2.ZERO
var _bot_check_time := 0.0
var _bot_wander := 0.0
var _bot_wander_dir := Vector2.ZERO
var _bot_ignore := {}


func _ready() -> void:
	rules = RoundRules.new(float(Game.settings.get("round_seconds", 60)))
	autoplay = bool(Game.settings.get("autoplay", false))
	var seed_value := int(Game.settings.get("rng_seed", -1))
	if seed_value >= 0:
		rng.seed = seed_value
	else:
		rng.randomize()
	_build_world()
	_build_ui()


func _build_world() -> void:
	var walls := StaticBody2D.new()
	var a := RoundRules.ARENA
	for rect in [Rect2(a.position.x - 20, a.position.y - 20, a.size.x + 40, 20), Rect2(a.position.x - 20, a.end.y, a.size.x + 40, 20),
			Rect2(a.position.x - 20, a.position.y, 20, a.size.y), Rect2(a.end.x, a.position.y, 20, a.size.y)]:
		var shape := CollisionShape2D.new()
		var box := RectangleShape2D.new()
		box.size = rect.size
		shape.shape = box
		shape.position = rect.get_center()
		walls.add_child(shape)
	add_child(walls)
	for o in RoundRules.obstacles():
		var body := StaticBody2D.new()
		body.position = o.pos
		var shape := CollisionShape2D.new()
		var circle := CircleShape2D.new()
		circle.radius = o.radius
		shape.shape = circle
		body.add_child(shape)
		add_child(body)
	player = CharacterBody2D.new()
	player.position = RoundRules.PLAYER_START
	player.motion_mode = CharacterBody2D.MOTION_MODE_FLOATING
	var pshape := CollisionShape2D.new()
	var pc := CircleShape2D.new()
	pc.radius = RoundRules.PLAYER_RADIUS
	pshape.shape = pc
	player.add_child(pshape)
	add_child(player)


func _build_ui() -> void:
	var layer := CanvasLayer.new()
	add_child(layer)
	hud = Label.new()
	hud.position = Vector2(12, 8)
	hud.add_theme_font_size_override("font_size", 20)
	layer.add_child(hud)
	var screen := Control.new()
	screen.mouse_filter = Control.MOUSE_FILTER_IGNORE
	layer.add_child(screen)
	var center := DemoUI.full_rect_center(screen)
	overlay = PanelContainer.new()
	overlay.custom_minimum_size = Vector2(380, 0)
	overlay.visible = false
	center.add_child(overlay)
	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 10)
	overlay.add_child(box)
	result_label = DemoUI.label(box, "", 24)
	status_label = DemoUI.label(box, "")
	retry_button = DemoUI.button(box, "Retry submit", _submit)
	retry_button.visible = false
	season_button = DemoUI.button(box, "Season", func(): _leave(Game.SEASON))
	menu_button = DemoUI.button(box, "Menu", func(): _leave(Game.MENU))
	_update_hud()


func _physics_process(delta: float) -> void:
	if finished:
		return
	var step := rules.advance(delta)
	for t in step.spawn_times:
		_spawn_nugget(t)
	for id in step.expired:
		_remove_nugget(id)
	if step.ended:
		finish_round()
		return
	var dir: Vector2 = _bot_direction(delta) if autoplay else Input.get_vector("move_left", "move_right", "move_up", "move_down")
	player.velocity = dir * SPEED
	player.move_and_slide()
	_update_hud()
	queue_redraw()


func _spawn_nugget(spawn_time: float) -> void:
	var points := []
	for id in nuggets:
		points.append(nuggets[id].position)
	var p = RoundRules.pick_spawn(rng, player.position, points)
	if p == null:
		push_warning("no free spot for a nugget at t=%.1f; skipped" % spawn_time)
		return
	var id := rules.add_nugget(spawn_time)
	var area := Area2D.new()
	area.position = p
	var shape := CollisionShape2D.new()
	var circle := CircleShape2D.new()
	circle.radius = RoundRules.NUGGET_RADIUS
	shape.shape = circle
	area.add_child(shape)
	area.body_entered.connect(_on_nugget_body_entered.bind(id))
	nuggets[id] = area
	add_child(area)


func _on_nugget_body_entered(body: Node, id: int) -> void:
	if body != player or finished:
		return
	if rules.collect(id):
		_remove_nugget(id)
		_update_hud()


func _remove_nugget(id: int) -> void:
	if nuggets.has(id):
		nuggets[id].queue_free()
		nuggets.erase(id)


func _update_hud() -> void:
	hud.text = "Time %d   Gold %d" % [ceili(rules.time_left()), rules.gold]


## Bot steering for --autoplay: head for the nearest nugget, slide around obstacles, and
## wander briefly when stuck.
func _bot_direction(delta: float) -> Vector2:
	_bot_check_time += delta
	if _bot_check_time >= BOT_STUCK_TIME:
		if player.position.distance_to(_bot_check_pos) < BOT_STUCK_DISTANCE:
			if _bot_target >= 0:
				_bot_ignore[_bot_target] = true
			_bot_wander = BOT_WANDER_TIME
			_bot_wander_dir = Vector2.RIGHT.rotated(rng.randf() * TAU)
		_bot_check_pos = player.position
		_bot_check_time = 0.0
	if _bot_wander > 0.0:
		_bot_wander -= delta
		return _bot_wander_dir
	_bot_target = -1
	var best := INF
	for id in nuggets:
		if _bot_ignore.has(id):
			continue
		var d: float = player.position.distance_to(nuggets[id].position)
		if d < best:
			best = d
			_bot_target = id
	if _bot_target < 0:
		# Nothing to chase: walk back to the start and wait there (not "stuck").
		_bot_check_pos = player.position
		_bot_check_time = 0.0
		var home := RoundRules.PLAYER_START - player.position
		return Vector2.ZERO if home.length() < 4.0 else home.normalized()
	var dir: Vector2 = (nuggets[_bot_target].position - player.position).normalized()
	var hit := player.get_last_slide_collision()
	if hit:
		var tangent := hit.get_normal().orthogonal()
		if tangent.dot(dir) < 0:
			tangent = -tangent
		dir = (dir + tangent).normalized()
	return dir


## Ends the round: stop play, then submit the gold once (or skip when there is none).
func finish_round() -> void:
	if finished:
		return
	finished = true
	player.velocity = Vector2.ZERO
	for id in nuggets.keys():
		_remove_nugget(id)
	_update_hud()
	queue_redraw()
	overlay.visible = true
	result_label.text = "Round over: %d gold" % rules.gold
	round_finished.emit(rules.gold)
	if rules.gold == 0:
		status_label.text = "No gold this round, nothing to submit"
		_open_panel_later()
		return
	_submit()


func _submit() -> void:
	if _submitting or not submit_result.is_empty() and not submit_result.has("error"):
		return
	_submitting = true
	retry_button.visible = false
	_set_nav_disabled(true)
	status_label.text = "Submitting…"
	Game.run(Game.kit.submit_gold.bind(rules.gold), _on_submitted)


func _on_submitted(r: Dictionary) -> void:
	_submitting = false
	_set_nav_disabled(false)
	submit_result = r
	if r.has("error"):
		if r.get("uncertain", false):
			status_label.text = str(r.error) + ". Open Season to check."
		else:
			status_label.text = str(r.error)
			retry_button.visible = true
	else:
		var rank = r.get("rank")
		status_label.text = "Rank %s, season score %d" % [str(int(rank)) if rank != null else "–", int(r.get("score", 0))]
		_open_panel_later()
	submit_done.emit(r)


## Opens the season panel after PANEL_DELAY. The timer's connection goes away with this
## scene, so leaving first cancels it.
func _open_panel_later() -> void:
	get_tree().create_timer(PANEL_DELAY).timeout.connect(_leave.bind(Game.SEASON))


func _leave(scene: String) -> void:
	if _left or _submitting:
		return
	_left = true
	Game.goto(scene)


func _set_nav_disabled(disabled: bool) -> void:
	season_button.disabled = disabled
	menu_button.disabled = disabled


func _draw() -> void:
	draw_rect(Rect2(0, 0, 800, 600), Color("#22301f"))
	draw_rect(RoundRules.ARENA, COLOR_GROUND)
	for p in RoundRules.TREES:
		draw_circle(p, RoundRules.TREE_RADIUS, COLOR_TREE)
	for p in RoundRules.BOULDERS:
		draw_circle(p, RoundRules.BOULDER_RADIUS, COLOR_BOULDER)
	for id in nuggets:
		draw_circle(nuggets[id].position, RoundRules.NUGGET_RADIUS + 2.0, COLOR_GOLD.darkened(0.5))
		draw_circle(nuggets[id].position, RoundRules.NUGGET_RADIUS, COLOR_GOLD)
	if player:
		draw_circle(player.position, RoundRules.PLAYER_RADIUS, COLOR_PLAYER)
