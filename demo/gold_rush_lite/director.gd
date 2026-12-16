extends Node
## Scripted runs, off unless started with `-- --record` or `-- --smoke`:
##
## --smoke   headless check against a running stack: log in, play an autoplay round,
##           submit, open the season panel, claim the daily reward; prints SMOKE PASS or
##           SMOKE FAIL and exits 0 or 1.
## --record  the run captured for docs/demo.gif (Movie Maker mode, see tools/record_demo.js):
##           same flow plus waiting for the per-minute reset and claiming the season reward,
##           with captions. Frames are paced to wall time, and SEGMENT lines mark the parts.

const FRAME_USEC := 33333 # 30 fps
const STEP_TIMEOUT := 30.0
const RESET_TIMEOUT := 90.0
const REWARD_POLL := 2.0
## Fails the whole run if it takes longer than this.
const WATCHDOG := 240.0

var mode := ""
var frame := 0
var _last_usec := 0
var _caption: Label
var _failed := false


func _ready() -> void:
	process_priority = -100
	await get_tree().process_frame # let Game parse settings first
	if bool(Game.settings.get("record", false)):
		mode = "record"
	elif bool(Game.settings.get("smoke", false)):
		mode = "smoke"
	if mode == "":
		set_process(false)
		return
	_build_caption()
	get_tree().create_timer(WATCHDOG).timeout.connect(func(): if not _failed: _fail("timed out after %d s" % int(WATCHDOG)))
	_run()


func _process(_delta: float) -> void:
	frame += 1
	if mode == "record":
		# Movie Maker renders as fast as it can and advances game time 1/30 s per frame.
		# Sleeping the rest of the frame budget keeps game time equal to wall time, which
		# network waits and the real season reset run on.
		var now := Time.get_ticks_usec()
		var spent := now - _last_usec
		if _last_usec > 0 and spent < FRAME_USEC:
			OS.delay_usec(FRAME_USEC - spent)
		_last_usec = Time.get_ticks_usec()


func segment(name: String) -> void:
	print("SEGMENT %s %d %d" % [name, frame, Time.get_ticks_msec()])


func caption(text: String) -> void:
	if _caption:
		_caption.text = text
		_caption.get_parent().visible = text != ""


func _build_caption() -> void:
	var layer := CanvasLayer.new()
	layer.layer = 100
	add_child(layer)
	var bar := PanelContainer.new()
	bar.position = Vector2(0, 560)
	bar.custom_minimum_size = Vector2(800, 40)
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0, 0, 0, 0.75)
	bar.add_theme_stylebox_override("panel", style)
	layer.add_child(bar)
	_caption = Label.new()
	_caption.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_caption.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_caption.add_theme_font_size_override("font_size", 18)
	bar.add_child(_caption)
	bar.visible = false


func _fail(why: String) -> void:
	_failed = true
	print("%s FAIL %s" % [mode.to_upper(), why])
	get_tree().quit(1)


func _scene() -> Node:
	return get_tree().current_scene


## Waits until the current scene is `path` (and ready), up to STEP_TIMEOUT.
func _wait_scene(path: String) -> Node:
	var deadline := Time.get_ticks_msec() + int(STEP_TIMEOUT * 1000)
	while Time.get_ticks_msec() < deadline:
		var s := _scene()
		if s and s.scene_file_path == path and s.is_node_ready():
			return s
		await get_tree().process_frame
	_fail("timed out waiting for " + path)
	return null


func _hold(seconds: float) -> void:
	await get_tree().create_timer(seconds).timeout


func _run() -> void:
	segment("start")
	var menu := await _wait_scene(Game.MENU)
	if menu == null:
		return
	if mode == "record":
		caption("Leaderboard seeded with 30 bot players")
		await _hold(2.0)
		caption("Play a round (shortened to %d s for the recording)" % int(Game.settings.round_seconds))
		await _hold(1.0)
	menu.play_button.pressed.emit()
	var round_scene := await _wait_scene(Game.ROUND)
	if round_scene == null:
		return
	segment("round")
	var gold: int = await round_scene.round_finished
	caption("")
	if gold <= 0:
		_fail("collected no gold")
		return
	var submitted: Dictionary = await round_scene.submit_done
	if submitted.has("error"):
		_fail("submit failed: " + str(submitted.error))
		return
	var expected := int(Game.settings.get("expect_ends_at", 0))
	if expected > 0 and int(submitted.get("ends_at", 0)) != expected:
		_fail("the round landed in another season period (%d, expected %d)" % [int(submitted.get("ends_at", 0)), expected])
		return
	print("%s submitted %d gold, rank %s" % [mode.to_upper(), gold, str(int(submitted.rank)) if submitted.get("rank") != null else "-"])
	var season := await _wait_scene(Game.SEASON)
	if season == null:
		return
	segment("panel")
	if mode == "record":
		caption("The kit's season panel: your rank and the top players")
	await _hold(2.5)
	if mode == "record":
		if not await _record_season_reward(season, int(submitted.ends_at)):
			return
	season.panel.get_node("%CloseButton").pressed.emit()
	menu = await _wait_scene(Game.MENU)
	if menu == null:
		return
	await _hold(1.5)
	if mode == "record":
		caption("Claim the daily reward")
	var deadline := Time.get_ticks_msec() + int(STEP_TIMEOUT * 1000)
	while menu.daily_button.disabled and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	menu.daily_button.pressed.emit()
	var daily: Dictionary = await await_result(Game.kit, Game.kit.daily_claimed, "daily_claim", STEP_TIMEOUT)
	if daily.has("error"):
		_fail("daily claim failed: " + str(daily.error))
		return
	print("%s daily +%d gold, streak %d" % [mode.to_upper(), int(daily.granted), int(daily.streak)])
	await _hold(2.5)
	segment("end")
	if not _failed:
		print("%s PASS" % mode.to_upper())
		get_tree().quit(0)


## Waits for the reset, polls until the reward appears, then claims it in the panel.
func _record_season_reward(season: Node, ends_at: int) -> bool:
	caption("Dev-mode test season resets every minute (sped up)")
	segment("wait_start")
	var deadline := Time.get_ticks_msec() + int(RESET_TIMEOUT * 1000)
	var reward_id := ""
	while Time.get_ticks_msec() < deadline and reward_id == "":
		if Game.kit.server_now() > ends_at + 1:
			var info: Dictionary = await Game.kit.get_season()
			reward_id = reward_for_period(info.get("pending_rewards", []), ends_at)
		if reward_id == "":
			await _hold(REWARD_POLL)
	if reward_id == "":
		_fail("no season reward for the period ending %d appeared after the reset" % ends_at)
		return false
	segment("wait_end")
	caption("Season over: claim the reward")
	await _hold(2.0)
	var button := claim_button(season.panel, reward_id)
	if button == null:
		_fail("the panel shows no Claim button for " + reward_id)
		return false
	button.pressed.emit()
	var claimed: Dictionary = await await_result(Game.kit, Game.kit.reward_claimed, "season_claim", STEP_TIMEOUT)
	if claimed.has("error"):
		_fail("reward claim failed: " + str(claimed.error))
		return false
	print("RECORD reward +%d gold" % int(claimed.granted))
	await _hold(3.0)
	return true


## The id of the pending reward for the season period that ended at `ends_at`, or "".
static func reward_for_period(pending, ends_at: int) -> String:
	if not (pending is Array):
		return ""
	for r in pending:
		if r is Dictionary and int(r.get("ends_at", 0)) == ends_at:
			return str(r.get("reward_id", ""))
	return ""


## The panel's Claim button for `reward_id`, or null.
static func claim_button(panel: Node, reward_id: String) -> Button:
	for row in panel.get_node("%PendingList").get_children():
		if row.has_meta("reward_id") and str(row.get_meta("reward_id")) == reward_id:
			return row.get_node_or_null("Claim")
	return null


## Waits for a write's outcome: the data from `success`, or {"error"} from the kit's
## request_error for `rpc_id`, or {"error": "timed out"} after `timeout` seconds.
func await_result(kit: SeasonKitClient, success: Signal, rpc_id: String, timeout: float) -> Dictionary:
	var box := {}
	var on_ok := func(data): if box.is_empty(): box["result"] = data
	var on_err := func(id, _arg, error): if box.is_empty() and id == rpc_id: box["result"] = {"error": str(error.get("error", "failed"))}
	success.connect(on_ok)
	kit.request_error.connect(on_err)
	var deadline := Time.get_ticks_msec() + int(timeout * 1000)
	while box.is_empty() and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	success.disconnect(on_ok)
	kit.request_error.disconnect(on_err)
	return box.get("result", {"error": "timed out after %d s" % int(timeout)})
