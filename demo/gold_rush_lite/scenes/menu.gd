extends Control
## Main menu: Play, Season, Daily reward, plus the player's name and gold.

var player_label: Label
var gold_label: Label
var status: Label
var play_button: Button
var season_button: Button
var daily_button: Button
var _daily := {}
var _claiming := false
var _tick := 0.0
var _error_shown := false
## Backoff for a daily status that is still not claimable after next_claim_at.
var _stale_delay := 0.0
var _stale_wait := 0.0


func _ready() -> void:
	var box := DemoUI.centered_column(self)
	DemoUI.label(box, "Gold Rush Lite", 32)
	player_label = DemoUI.label(box, "")
	gold_label = DemoUI.label(box, "", 20)
	play_button = DemoUI.button(box, "Play", _on_play)
	season_button = DemoUI.button(box, "Season", _on_season)
	daily_button = DemoUI.button(box, "Daily reward", _on_daily)
	daily_button.disabled = true
	status = DemoUI.label(box, "")
	refresh()


func refresh() -> void:
	refresh_account()
	refresh_daily()


func refresh_account() -> void:
	Game.run(Game.fetch_account, _on_account)


func _on_account(account: Dictionary) -> void:
	if account.has("error"):
		_show_error(account.error)
		return
	_clear_error()
	player_label.text = "Signed in as " + str(account.username)
	gold_label.text = "Gold: %d" % int(account.gold)


func refresh_daily() -> void:
	Game.run(Game.kit.get_daily, _on_daily_status)


func _on_daily_status(d: Dictionary) -> void:
	if d.has("error"):
		_show_error(d.error)
		daily_button.text = "Daily reward (retry)"
		daily_button.disabled = _claiming
		_daily = {}
		return
	_clear_error()
	_daily = d
	_render_daily()


func _show_error(message: String) -> void:
	status.text = message
	_error_shown = true


func _clear_error() -> void:
	if _error_shown:
		status.text = ""
		_error_shown = false


func _process(delta: float) -> void:
	_stale_wait = maxf(_stale_wait - delta, 0.0)
	_tick += delta
	if _tick >= 1.0:
		_tick = 0.0
		_render_daily()


func _render_daily() -> void:
	if _claiming or _daily.is_empty():
		return
	if bool(_daily.get("can_claim", false)):
		_stale_delay = 0.0
		daily_button.text = "Daily reward: claim day %d (+%d %s)" % [int(_daily.next_streak), int(_daily.next_reward), str(_daily.currency)]
		daily_button.disabled = false
	else:
		var left := Game.kit.seconds_until(_daily.get("next_claim_at", 0))
		if left <= 0:
			daily_button.disabled = true
			if _stale_wait > 0.0:
				daily_button.text = "Daily reward: available soon"
				return
			# Refresh now; if the answer is still not claimable, wait 5 s, then 10, … 60.
			_stale_delay = 5.0 if _stale_delay == 0.0 else minf(_stale_delay * 2.0, 60.0)
			_stale_wait = _stale_delay
			_daily = {}
			refresh_daily()
			return
		_stale_delay = 0.0
		daily_button.text = "Daily reward: come back in " + SeasonKitClient.format_countdown(left)
		daily_button.disabled = true


func _on_play() -> void:
	Game.goto(Game.ROUND)


func _on_season() -> void:
	Game.goto(Game.SEASON)


func _on_daily() -> void:
	if _claiming:
		return
	if _daily.is_empty():
		_clear_error()
		refresh_daily()
		return
	_claiming = true
	_set_nav_disabled(true)
	daily_button.text = "Claiming…"
	status.text = ""
	_error_shown = false
	Game.run(Game.kit.claim_daily, _on_daily_claimed)


func _on_daily_claimed(r: Dictionary) -> void:
	_claiming = false
	_set_nav_disabled(false)
	if r.has("error") and int(r.get("code", 0)) != SeasonKitClient.CODE_ALREADY_EXISTS:
		_show_error(r.error)
		_render_daily()
		return
	if not r.has("error"):
		_error_shown = false
		status.text = "+%d %s, streak day %d" % [int(r.granted), str(r.currency), int(r.streak)]
		if r.get("balance") != null:
			gold_label.text = "Gold: %d" % int(r.balance)
		else:
			refresh_account()
	refresh_daily()


func _set_nav_disabled(disabled: bool) -> void:
	play_button.disabled = disabled
	season_button.disabled = disabled
	daily_button.disabled = disabled
