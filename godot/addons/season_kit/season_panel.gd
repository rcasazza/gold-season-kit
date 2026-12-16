class_name SeasonKitPanel
extends PanelContainer
## A ready-made season screen: season name, countdown, top players, the player's rank,
## pending rewards with Claim buttons, and the daily reward button.
##
##     var panel: SeasonKitPanel = preload("res://addons/season_kit/season_panel.tscn").instantiate()
##     add_child(panel)
##     panel.setup(season_kit_client)
##
## The panel never awaits the client: it sends requests and draws from the client's
## signals, so freeing it while a request is running is safe. Set `theme` on the panel or
## a parent to restyle it.

signal closed

## How many leaderboard rows to show.
@export var top_count_shown := 20

const FIRST_REFETCH_JITTER_MIN := 1.0
const FIRST_REFETCH_JITTER_MAX := 5.0
## A second season fetch after a reset, so rewards written by the settlement show up.
const REWARD_REFETCH_DELAY := 15.0
const BACKOFF_MIN := 5.0
const BACKOFF_MAX := 60.0

var _sc: SeasonKitClient
var _season := {}
var _daily := {}
var _claiming := {}
var _daily_busy := false
var _season_refetch_at := -1.0
var _reward_refetch_at := -1.0
var _daily_refetch_at := -1.0
var _season_backoff := BACKOFF_MIN
var _daily_backoff := BACKOFF_MIN
var _tick := 0.0
## "loading", "error" or "info": new data clears loading and error messages, not info.
var _status_kind := ""
var _rng := RandomNumberGenerator.new()


func _ready() -> void:
	_rng.randomize()
	%CloseButton.pressed.connect(_on_close_pressed)
	%RefreshButton.pressed.connect(refresh)
	%DailyButton.pressed.connect(_on_daily_pressed)
	visibility_changed.connect(_on_visibility_changed)
	_render_season()
	_render_daily()
	set_process(is_visible_in_tree())
	if _sc != null and is_visible_in_tree():
		refresh()


## Connects the panel to a SeasonKitClient and loads data if the panel is showing.
func setup(season_client: SeasonKitClient) -> void:
	if _sc != null:
		for pair in _connections():
			if _sc.is_connected(pair[0], pair[1]):
				_sc.disconnect(pair[0], pair[1])
	_sc = season_client
	for pair in _connections():
		_sc.connect(pair[0], pair[1])
	if is_node_ready() and is_visible_in_tree():
		refresh()


## Fetches the season and the daily status. Results arrive through the client's signals.
func refresh() -> void:
	if _sc == null:
		return
	_set_status("Loading…", "loading")
	_sc.get_season()
	_sc.get_daily()


func _connections() -> Array:
	return [
		["season_updated", _on_season_updated],
		["daily_updated", _on_daily_updated],
		["reward_claimed", _on_reward_claimed],
		["daily_claimed", _on_daily_claimed],
		["score_submitted", _on_score_submitted],
		["request_error", _on_request_error],
	]


func _process(delta: float) -> void:
	_tick += delta
	if _tick < 1.0:
		return
	_tick = 0.0
	_on_second()


# Once a second while visible: update countdowns and run any scheduled re-fetch.
func _on_second() -> void:
	if _sc == null:
		return
	_render_countdown()
	_render_daily_button()
	var now := _sc.server_now()
	if _season_refetch_at > 0.0 and now >= _season_refetch_at:
		_season_refetch_at = -1.0
		_sc.get_season()
	if _reward_refetch_at > 0.0 and now >= _reward_refetch_at:
		_reward_refetch_at = -1.0
		_sc.get_season()
	if _daily_refetch_at > 0.0 and now >= _daily_refetch_at:
		_daily_refetch_at = -1.0
		_sc.get_daily()


func _jitter() -> float:
	return _rng.randf_range(FIRST_REFETCH_JITTER_MIN, FIRST_REFETCH_JITTER_MAX)


func _on_season_updated(data: Dictionary) -> void:
	var previous_end := int(_season.get("ends_at", 0))
	_season = data
	var ends_at := int(data.get("ends_at", 0))
	var server_time := int(data.get("server_time", 0))
	if ends_at > server_time:
		# Re-fetch just after the reset, with jitter so open panels don't all call at once.
		_season_refetch_at = ends_at + _jitter()
		_season_backoff = BACKOFF_MIN
		if previous_end > 0 and ends_at != previous_end:
			_reward_refetch_at = server_time + REWARD_REFETCH_DELAY
	else:
		_season_refetch_at = server_time + _season_backoff
		_season_backoff = minf(_season_backoff * 2.0, BACKOFF_MAX)
	if _status_kind != "info":
		_set_status("", "")
	_render_season()


func _on_daily_updated(data: Dictionary) -> void:
	_daily = data
	# _daily_busy is cleared only by the claim's own result, not by an overlapping refresh.
	_daily_backoff = BACKOFF_MIN
	_daily_refetch_at = -1.0 if bool(data.get("can_claim", false)) else float(data.get("next_claim_at", 0)) + _jitter()
	_render_daily()


func _on_reward_claimed(data: Dictionary) -> void:
	_claiming.erase(str(data.get("reward_id", "")))
	_set_status("+%s %s (balance %s)" % [_num(data.get("granted")), str(data.get("currency", "")), _num(data.get("balance"))], "info")
	_sc.get_season()


func _on_daily_claimed(data: Dictionary) -> void:
	_daily_busy = false
	_set_status("+%s %s, streak day %s (balance %s)" % [_num(data.get("granted")), str(data.get("currency", "")), _num(data.get("streak")), _num(data.get("balance"))], "info")
	_sc.get_daily()


func _on_score_submitted(_data: Dictionary) -> void:
	refresh()


func _on_request_error(rpc_id: String, arg: String, error: Dictionary) -> void:
	var code := int(error.get("code", 0))
	if code == SeasonKitClient.CODE_IN_PROGRESS:
		return
	match rpc_id:
		"season_claim":
			_claiming.erase(arg)
			if code == SeasonKitClient.CODE_ALREADY_EXISTS:
				# Already paid (for example a retried request that reached the server).
				_sc.get_season()
				return
			_render_pending()
		"daily_claim":
			_daily_busy = false
			if code == SeasonKitClient.CODE_ALREADY_EXISTS:
				_sc.get_daily()
				return
			_render_daily()
		"season_info":
			_season_refetch_at = _sc.server_now() + _season_backoff
			_season_backoff = minf(_season_backoff * 2.0, BACKOFF_MAX)
		"daily_status":
			_daily_refetch_at = _sc.server_now() + _daily_backoff
			_daily_backoff = minf(_daily_backoff * 2.0, BACKOFF_MAX)
	_set_status(str(error.get("error", "Request failed")), "error")


func _on_claim_pressed(reward_id: String) -> void:
	if _claiming.has(reward_id) or _sc == null:
		return
	_claiming[reward_id] = true
	_render_pending()
	_sc.claim_reward(reward_id)


func _on_daily_pressed() -> void:
	if _daily_busy or _sc == null:
		return
	_daily_busy = true
	_render_daily()
	_sc.claim_daily()


func _on_close_pressed() -> void:
	hide()
	closed.emit()


func _on_visibility_changed() -> void:
	set_process(is_visible_in_tree())
	if is_visible_in_tree() and _sc != null:
		refresh()


func _set_status(text: String, kind: String) -> void:
	%Status.text = text
	_status_kind = kind


static func _num(value) -> String:
	if value == null or not (typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT):
		return "–"
	return str(int(value))


func _render_countdown() -> void:
	if _season.is_empty() or _sc == null:
		%Countdown.text = ""
		return
	var left := _sc.seconds_until(_season.get("ends_at", 0))
	%Countdown.text = "Ends in " + SeasonKitClient.format_countdown(left) if left > 0 else "Season ended, updating…"


func _render_season() -> void:
	%SeasonName.text = str(_season.get("season_id", "Season")) if not _season.is_empty() else "Season"
	_render_countdown()
	var me = _season.get("me")
	if _season.is_empty():
		%MyRank.text = "Loading…"
	elif me is Dictionary:
		%MyRank.text = "You: rank %s, score %s" % [_num(me.get("rank")), _num(me.get("score"))]
	else:
		%MyRank.text = "You: no score yet this season"
	_clear(%TopList)
	var top = _season.get("top", [])
	if not (top is Array) or top.is_empty():
		_add_label(%TopList, "No scores yet" if not _season.is_empty() else "")
	else:
		for entry in top.slice(0, top_count_shown):
			if entry is Dictionary:
				_add_label(%TopList, "%s. %s  %s" % [_num(entry.get("rank")), str(entry.get("username", "?")), _num(entry.get("score"))])
	_render_pending()


func _render_pending() -> void:
	_clear(%PendingList)
	var pending = _season.get("pending_rewards", [])
	if not (pending is Array) or pending.is_empty():
		_add_label(%PendingList, "No rewards to claim" if not _season.is_empty() else "")
		return
	for reward in pending:
		if not (reward is Dictionary):
			continue
		var reward_id := str(reward.get("reward_id", ""))
		var row := HBoxContainer.new()
		var label := Label.new()
		label.text = "Rank %s in %s: %s %s" % [_num(reward.get("rank")), str(reward.get("season_id", "")), _num(reward.get("gold")), str(reward.get("currency", ""))]
		label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		var button := Button.new()
		button.name = "Claim"
		button.text = "Claiming…" if _claiming.has(reward_id) else "Claim"
		button.disabled = _claiming.has(reward_id) or reward_id == ""
		button.pressed.connect(_on_claim_pressed.bind(reward_id))
		row.add_child(label)
		row.add_child(button)
		row.set_meta("reward_id", reward_id)
		%PendingList.add_child(row)


func _render_daily() -> void:
	if _daily.is_empty():
		%DailyLabel.text = "Daily reward"
	else:
		var streak := int(_daily.get("streak", 0))
		var text := "Daily streak: day %d" % streak if streak > 0 else "Daily streak: none"
		var expires = _daily.get("streak_expires_at")
		if streak > 0 and expires != null and _sc != null and bool(_daily.get("can_claim", false)):
			text += " (ends in %s)" % SeasonKitClient.format_countdown(_sc.seconds_until(expires))
		%DailyLabel.text = text
	_render_daily_button()


func _render_daily_button() -> void:
	var button: Button = %DailyButton
	if _daily.is_empty():
		button.text = "Loading…"
		button.disabled = true
	elif _daily_busy:
		button.text = "Claiming…"
		button.disabled = true
	elif bool(_daily.get("can_claim", false)):
		button.text = "Claim day %s: +%s %s" % [_num(_daily.get("next_streak")), _num(_daily.get("next_reward")), str(_daily.get("currency", ""))]
		button.disabled = false
	else:
		var left := _sc.seconds_until(_daily.get("next_claim_at", 0)) if _sc != null else 0
		button.text = "Come back in " + SeasonKitClient.format_countdown(left)
		button.disabled = true


static func _clear(container: Node) -> void:
	for child in container.get_children():
		container.remove_child(child)
		child.queue_free()


static func _add_label(container: Node, text: String) -> void:
	var label := Label.new()
	label.text = text
	container.add_child(label)
