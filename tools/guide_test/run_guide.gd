extends Node
## Runs the examples from docs/godot-guide.md against a stack in dev mode. Started by
## tools/test_guide.sh, which copies the examples next to this script. Prints one line per
## check, then GUIDE PASS or GUIDE FAIL, and exits 0 or 1.

const STEP_TIMEOUT := 20.0
const RESET_TIMEOUT := 100.0
const WATCHDOG := 200.0

var _failures := 0


func _ready() -> void:
	get_tree().create_timer(WATCHDOG).timeout.connect(func(): _finish("timed out after %d s" % int(WATCHDOG)))
	await _run()
	_finish("")


func _check(ok: bool, what: String) -> bool:
	print(("  ok   " if ok else "  FAIL ") + what)
	if not ok:
		_failures += 1
	return ok


func _finish(why: String) -> void:
	if why != "":
		_failures += 1
		print("  FAIL " + why)
	print("GUIDE PASS" if _failures == 0 else "GUIDE FAIL %d check(s)" % _failures)
	get_tree().quit(0 if _failures == 0 else 1)


## Waits until cond() is true, up to `timeout` seconds.
func _until(cond: Callable, timeout := STEP_TIMEOUT) -> bool:
	var deadline := Time.get_ticks_msec() + int(timeout * 1000)
	while Time.get_ticks_msec() < deadline:
		if cond.call():
			return true
		await get_tree().process_frame
	return cond.call()


func _wait(seconds: float) -> void:
	await get_tree().create_timer(seconds).timeout


func _dev(body: Dictionary) -> Dictionary:
	var r = await Backend.client.rpc_async(Backend.session, "dev_set_day_offset", JSON.stringify(body))
	return SeasonKitClient.parse_result(r)


func _make(script_path: String, base: Node, children := {}) -> Node:
	base.set_script(load(script_path))
	for child_name in children:
		var c: Node = children[child_name]
		c.name = child_name
		base.add_child(c)
	return base


func _labels(view: Node, prefix: String) -> bool:
	for c in view.get_children():
		if c is Label and not c.is_queued_for_deletion() and c.text.begins_with(prefix):
			return true
	return false


func _claim_button(view: Node, reward_id: String) -> Button:
	for c in view.get_children():
		if c is Button and not c.is_queued_for_deletion() and c.get_meta("reward_id", "") == reward_id:
			return c
	return null


func _run() -> void:
	# --- 2. Log in ---
	DirAccess.remove_absolute(Backend.DEVICE_ID_FILE) # a new player for every run
	_check(Backend.kit != null, "backend.gd creates the kit at startup")
	_check(Nakama.logger._level == NakamaLogger.LOG_LEVEL.ERROR, "backend.gd sets the Nakama log level to errors only (no session tokens in logs)")
	var kit := Backend.kit
	var title := _make("res://title.gd", Control.new(), {"Status": Label.new()})
	add_child(title)
	var status: Label = title.get_node("Status")
	await _until(func(): return status.text != "Connecting...")
	if not _check(status.text == "Ready", "title.gd logs in (status: %s)" % status.text):
		return
	title.queue_free()
	var user_id: String = Backend.session.user_id
	_check(FileAccess.file_exists(Backend.DEVICE_ID_FILE), "backend.gd stores the device id")

	var results := []
	var count := {"n": 0}
	Backend.logged_in.connect(func(): count.n += 1)
	var both := func(): results.append(await Backend.login())
	both.call()
	both.call()
	await _until(func(): return results.size() == 2)
	_check(results == ["", ""] and count.n == 1, "two logins at once share one request (%s, %d logged_in)" % [str(results), count.n])
	_check(Backend.kit == kit and Backend.session.user_id == user_id, "logging in again keeps the kit and the player")

	var old_token: String = Backend.session.token
	await _wait(1.1) # a new token needs a new issue time
	kit.session_expired.emit()
	_check(await _until(func(): return Backend.session.token != old_token), "session_expired logs in again")
	_check(Backend.session.user_id == user_id and kit.session == Backend.session, "the kit uses the new session")

	var dev := await _dev({"days": 0})
	if not _check(not dev.has("error"), "the server is in dev mode (%s)" % str(dev.get("error", "ok"))):
		return

	# --- 3. Set the player's name ---
	var entry := _make("res://name_entry.gd", VBoxContainer.new(), {"Name": LineEdit.new(), "Status": Label.new()})
	add_child(entry)
	var name_field: LineEdit = entry.get_node("Name")
	var name_status: Label = entry.get_node("Status")
	var random_name: String = Backend.session.username
	var saving := func(text: String) -> String:
		name_status.text = ""
		name_field.text_submitted.emit(text)
		await _until(func(): return name_status.text not in ["", "Saving..."])
		return name_status.text
	_check(await saving.call("   ") == "Enter a name", "name_entry.gd refuses a blank name")
	_check(await saving.call("x".repeat(129)) == "That name is too long", "set_player_name refuses a name over 128 bytes")
	_check(Backend.session.username == random_name, "a refused name keeps the old one")
	# Another player takes a name first.
	var taken := "taken_%d" % (Time.get_ticks_usec() % 100000000)
	var other: NakamaSession = await Backend.client.authenticate_device_async("dev-guide-other-%d" % Time.get_ticks_usec(), null, true)
	var took = await Backend.client.update_account_async(other, taken)
	if _check(not other.is_exception() and not took.is_exception(), "a second player takes a name"):
		_check(await saving.call(taken) == "That name is taken", "name_entry.gd reports a taken name")
		_check(Backend.session.username == random_name, "a taken name keeps the old one")
	var my_name := "Guide Miner %d" % (Time.get_ticks_usec() % 100000000)
	var token_before: String = Backend.session.token
	await _wait(1.1) # a new token needs a new issue time
	_check(await saving.call("  " + my_name + " ") == "Saved", "name_entry.gd saves a name, spaces trimmed")
	_check(Backend.session.username == my_name and Backend.session.token != token_before, "set_player_name logs in again with the new name")
	_check(Backend.session.user_id == user_id and kit.session == Backend.session, "the player and the kit's session carry over")
	_check(name_field.editable, "name_entry.gd lets the player edit again")
	entry.queue_free()

	# --- Handling errors: error_toast.gd ---
	var toast := _make("res://error_toast.gd", Label.new())
	add_child(toast)
	var bad := await kit.submit_gold(500)
	_check(bad.has("error") and int(bad.code) == 3, "submitting 500 is refused with code 3")
	_check(toast.visible and toast.text == str(bad.error), "error_toast.gd shows the error")
	await _wait(2.0)
	await kit.claim_reward("nope:1")
	await _wait(1.5)
	_check(toast.visible and toast.text != str(bad.error), "error_toast.gd keeps a newer message up for its own 3 s")

	# --- 4. Submit a score ---
	var round_end := _make("res://round_end.gd", Node.new())
	add_child(round_end)
	var got := {}
	round_end.rank_changed.connect(func(t): got["rank"] = t)
	await round_end.finish_round(7)
	_check(str(got.get("rank", "")).begins_with("Rank #"), "round_end.gd submits and reports the rank (%s)" % str(got.get("rank", "nothing")))
	var after_submit := await kit.get_season()
	var submitted_ends_at := int(after_submit.ends_at)
	var own = await Backend.client.list_leaderboard_records_async(Backend.session, str(after_submit.season_id), [user_id], null, 1)
	var own_name: String = own.owner_records[0].username if not own.is_exception() and own.owner_records.size() == 1 else "(no record)"
	_check(own_name == my_name, "the leaderboard shows the chosen name (%s)" % own_name)

	# --- 5. The ready-made panel ---
	var screen := _make("res://season_screen.gd", Control.new())
	add_child(screen)
	_check(screen.get_children().any(func(c): return c is SeasonKitPanel), "season_screen.gd adds a SeasonKitPanel")
	_check(screen.MENU == "res://title.tscn", "season_screen.gd goes back to the title scene the guide makes (%s)" % screen.MENU)
	screen.queue_free()

	# --- 6. Your own UI ---
	var gone := _make("res://my_season_view.gd", VBoxContainer.new())
	add_child(gone)
	gone.queue_free() # freed while its request runs: must not error
	var view := _make("res://my_season_view.gd", VBoxContainer.new())
	add_child(view)
	_check(await _until(func(): return _labels(view, "Your rank: #")), "my_season_view.gd shows the player's rank")
	_check(_labels(view, "Season ends in "), "my_season_view.gd shows the countdown")

	# --- 7. Daily rewards ---
	_check(not (await _dev({"days": 0, "reset_state": true})).has("error"), "dev reset of the daily streak")
	var daily := _make("res://daily_button.gd", Button.new())
	add_child(daily)
	_check(await _until(func(): return not daily.disabled and daily.text.begins_with("Claim ")), "daily_button.gd offers the reward (%s)" % daily.text)
	daily.pressed.emit()
	_check(await _until(func(): return daily.disabled and daily.text.begins_with("Next reward in ")), "daily_button.gd claims it and shows the next time (%s)" % daily.text)

	# --- 8. Balance ---
	var gold: int = await load("res://wallet.gd").get_gold()
	_check(gold >= 10, "wallet.gd reads the balance (%d)" % gold)

	# --- Season end: reward and notification ---
	print("  ...  waiting for the one-minute season to reset")
	var reward_id := "%s:%d" % [str((await kit.get_season()).season_id), submitted_ends_at]
	var deadline := Time.get_ticks_msec() + int(RESET_TIMEOUT * 1000)
	while _claim_button(view, reward_id) == null and Time.get_ticks_msec() < deadline:
		await _wait(3.0)
		if kit.server_now() >= submitted_ends_at + 1:
			view.refresh()
	var reward_button := _claim_button(view, reward_id)
	if not _check(reward_button != null, "my_season_view.gd shows a Claim button for " + reward_id):
		return

	var news: Array[String] = await load("res://season_news.gd").fetch()
	_check(news.any(func(m): return m.begins_with("Season over: you placed #")), "season_news.gd reads the notification (%d message(s))" % news.size())
	var again: Array[String] = await load("res://season_news.gd").fetch()
	_check(again.is_empty(), "season_news.gd deleted what it read")

	var before: int = await load("res://wallet.gd").get_gold()
	await _until(func(): return _claim_button(view, reward_id) != null) # a refresh may have redrawn it
	_claim_button(view, reward_id).pressed.emit()
	_check(await _until(func(): return _claim_button(view, reward_id) == null), "my_season_view.gd claims the reward and refreshes")
	var after: int = await load("res://wallet.gd").get_gold()
	_check(after > before, "the claim paid gold (%d -> %d)" % [before, after])
	var twice := await kit.claim_reward(reward_id)
	_check(int(twice.get("code", 0)) == SeasonKitClient.CODE_ALREADY_EXISTS, "claiming again returns code 6")
