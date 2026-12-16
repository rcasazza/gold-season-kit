class_name RoundRules
extends RefCounted
## The round's timing, spawning and scoring, without any nodes, so it can be unit-tested.
##
## One nugget spawns every 2 s of round time (t = 2, 4, …, while t < duration), lives 6 s
## and is worth 1 gold. A 60 s round spawns 29, under the server's 50-per-submit cap.

const SPAWN_INTERVAL := 2.0
const NUGGET_LIFETIME := 6.0
const NUGGET_VALUE := 1
const NUGGET_RADIUS := 10.0
const PLAYER_RADIUS := 14.0
const SPAWN_MARGIN := 16.0
const MIN_PLAYER_DISTANCE := 80.0
const SPAWN_TRIES := 30

## Play area: the top 40 px hold the HUD and the bottom 40 px the recording's captions.
const ARENA := Rect2(0, 40, 800, 520)
const TREE_RADIUS := 22.0
const BOULDER_RADIUS := 28.0
const TREES: Array[Vector2] = [Vector2(150, 150), Vector2(640, 130), Vector2(300, 430), Vector2(520, 300), Vector2(110, 480), Vector2(700, 470)]
const BOULDERS: Array[Vector2] = [Vector2(400, 160), Vector2(240, 280), Vector2(600, 520), Vector2(680, 300), Vector2(420, 520)]
const PLAYER_START := Vector2(400, 330)

var duration: float
var time := 0.0
var gold := 0
var ended := false
var _next_spawn := SPAWN_INTERVAL
var _next_id := 1
## Live nuggets: id -> expiry time.
var live := {}


func _init(p_duration := 60.0) -> void:
	duration = p_duration


## Number of nuggets a round of this length spawns.
static func spawn_count(p_duration: float) -> int:
	var n := 0
	var t := SPAWN_INTERVAL
	while t < p_duration:
		n += 1
		t += SPAWN_INTERVAL
	return n


## All obstacles as {"pos": Vector2, "radius": float}.
static func obstacles() -> Array:
	var out := []
	for p in TREES:
		out.append({"pos": p, "radius": TREE_RADIUS})
	for p in BOULDERS:
		out.append({"pos": p, "radius": BOULDER_RADIUS})
	return out


## Advances round time. Returns {"spawn_times": [...], "expired": [ids], "ended": bool}
## where "ended" is true only on the step that ends the round.
func advance(delta: float) -> Dictionary:
	var result := {"spawn_times": [], "expired": [], "ended": false}
	if ended:
		return result
	time = minf(time + maxf(delta, 0.0), duration)
	while _next_spawn < duration and time >= _next_spawn:
		result.spawn_times.append(_next_spawn)
		_next_spawn += SPAWN_INTERVAL
	for id in live.keys():
		if time >= live[id]:
			live.erase(id)
			result.expired.append(id)
	if time >= duration:
		ended = true
		result.ended = true
	return result


## Registers a nugget spawned at `spawn_time`; returns its id.
func add_nugget(spawn_time: float) -> int:
	var id := _next_id
	_next_id += 1
	live[id] = spawn_time + NUGGET_LIFETIME
	return id


## Counts a pickup once. False for unknown, expired or already collected nuggets, or
## after the round ended.
func collect(id: int) -> bool:
	if ended or not live.has(id):
		return false
	live.erase(id)
	gold += NUGGET_VALUE
	return true


func time_left() -> float:
	return maxf(duration - time, 0.0)


## A random free spot for a nugget, or null after SPAWN_TRIES failed draws.
static func pick_spawn(rng: RandomNumberGenerator, player: Vector2, nuggets: Array) -> Variant:
	var edge := NUGGET_RADIUS + PLAYER_RADIUS + SPAWN_MARGIN
	for i in SPAWN_TRIES:
		var p := Vector2(rng.randf_range(ARENA.position.x + edge, ARENA.end.x - edge), rng.randf_range(ARENA.position.y + edge, ARENA.end.y - edge))
		if is_free(p, player, nuggets):
			return p
	return null


static func is_free(p: Vector2, player: Vector2, nuggets: Array) -> bool:
	var edge := NUGGET_RADIUS + PLAYER_RADIUS + SPAWN_MARGIN
	if p.x < ARENA.position.x + edge or p.x > ARENA.end.x - edge or p.y < ARENA.position.y + edge or p.y > ARENA.end.y - edge:
		return false
	if p.distance_to(player) < MIN_PLAYER_DISTANCE:
		return false
	for o in obstacles():
		if p.distance_to(o.pos) < o.radius + edge:
			return false
	for n in nuggets:
		if p.distance_to(n) < NUGGET_RADIUS * 2.0 + SPAWN_MARGIN:
			return false
	return true
