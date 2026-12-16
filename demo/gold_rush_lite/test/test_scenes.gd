extends GutTest
## Login, menu and round scenes against a fake Nakama client. Game.goto_hook records
## navigation instead of changing scenes.

const Fakes = preload("res://test/fakes.gd")
const LoginScene := preload("res://scenes/login.tscn")
const MenuScene := preload("res://scenes/menu.tscn")
const RoundScene := preload("res://scenes/round.tscn")

var fake: Fakes.FakeClient
var went: Array
var _saved_settings: Dictionary


func before_each():
	_saved_settings = Game.settings.duplicate()
	Game.settings.round_seconds = 60
	Game.settings.autoplay = false
	Game.settings.rng_seed = 7
	Game.settings.username = ""
	Game.settings.device_id = "test-device-123"
	fake = Fakes.FakeClient.new()
	Game.use_session(fake, Fakes.FakeSession.new())
	went = []
	Game.goto_hook = func(p): went.append(p)


func after_each():
	Game.goto_hook = Callable()
	Game.settings = _saved_settings
	Game.login_message = ""


func _frames(n := 4):
	await wait_process_frames(n)


func _down_session() -> Fakes.FakeSession:
	var s := Fakes.FakeSession.new()
	s._ex = NakamaException.new("HTTPRequest failed!", 4, -1)
	return s


# --- login ---------------------------------------------------------------

func test_login_success_opens_menu():
	fake.auth_result = Fakes.FakeSession.new()
	add_child_autofree(LoginScene.instantiate())
	await _frames()
	assert_eq(fake.auth_calls, ["test-device-123"])
	assert_eq(went, [Game.MENU])


func test_login_failure_shows_message_and_retry_works():
	fake.auth_result = _down_session()
	var login = add_child_autofree(LoginScene.instantiate())
	await _frames()
	assert_eq(went, [])
	assert_string_contains(login.status.text, "Can't reach the server at 127.0.0.1")
	assert_true(login.retry_button.visible)
	fake.auth_result = Fakes.FakeSession.new()
	login.retry_button.pressed.emit()
	assert_false(login.retry_button.visible, "hidden while retrying")
	login.retry_button.pressed.emit() # a double press must not log in twice
	await _frames()
	assert_eq(fake.auth_calls.size(), 2)
	assert_eq(went, [Game.MENU])


func test_login_server_error_shows_server_message():
	var s := Fakes.FakeSession.new()
	s._ex = NakamaException.new("Server key invalid", 401, 16)
	fake.auth_result = s
	var login = add_child_autofree(LoginScene.instantiate())
	await _frames()
	assert_eq(login.status.text, "Server key invalid")


func test_login_sets_username_when_given():
	Game.settings.username = "demo_player"
	fake.auth_result = Fakes.FakeSession.new()
	add_child_autofree(LoginScene.instantiate())
	await _frames(6)
	assert_eq(fake.renamed, ["demo_player"])
	assert_eq(went, [Game.MENU])


func test_login_shows_the_forced_logout_message():
	Game.login_message = "Session expired, please log in again"
	fake.auth_result = _down_session()
	var login = add_child_autofree(LoginScene.instantiate())
	assert_string_contains(login.status.text, "Session expired")
	await _frames()
	assert_eq(Game.login_message, "")


func test_login_scene_freed_mid_request_is_not_resumed():
	fake.auth_result = Fakes.FakeSession.new()
	var login = LoginScene.instantiate()
	add_child(login)
	login.free()
	await _frames()
	assert_eq(went, [], "no navigation from a freed scene")


# --- menu ----------------------------------------------------------------

func test_menu_shows_account_and_claimable_daily():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	assert_eq(menu.player_label.text, "Signed in as ada")
	assert_eq(menu.gold_label.text, "Gold: 42")
	assert_eq(menu.daily_button.text, "Daily reward: claim day 3 (+20 gold)")
	assert_false(menu.daily_button.disabled)


func test_menu_daily_already_claimed_shows_countdown():
	var now := int(Time.get_unix_time_from_system())
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"can_claim": false, "claimed_today": true, "next_claim_at": now + 3725, "server_time": now}))
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	assert_true(menu.daily_button.disabled)
	assert_string_contains(menu.daily_button.text, "come back in 01:02:05")


func test_menu_daily_claim_updates_gold_and_blocks_navigation_while_running():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	fake.hold = true
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": 62, "today": "2026-12-16", "next_claim_at": 0}))
	menu.daily_button.pressed.emit()
	assert_true(menu.play_button.disabled)
	assert_true(menu.season_button.disabled)
	assert_true(menu.daily_button.disabled)
	assert_eq(menu.daily_button.text, "Claiming…")
	menu.daily_button.pressed.emit() # ignored while claiming
	fake.hold = false
	fake.release.emit()
	await _frames()
	assert_eq(fake.ids().count("daily_claim"), 1)
	assert_eq(menu.status.text, "+20 gold, streak day 3")
	assert_eq(menu.gold_label.text, "Gold: 62")
	assert_false(menu.play_button.disabled)


func test_menu_daily_claim_null_balance_rereads_account():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	var acc := Fakes.FakeAccount.new()
	acc.wallet = "{\"gold\": 77}"
	fake.account_result = acc
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": null}))
	menu.daily_button.pressed.emit()
	await _frames(8)
	assert_eq(menu.gold_label.text, "Gold: 77")


func test_menu_daily_claim_error_is_shown_and_button_comes_back():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	fake.queue("daily_claim", Fakes.network_down())
	menu.daily_button.pressed.emit()
	await _frames()
	assert_eq(menu.status.text, "Can't reach the server")
	assert_false(menu.play_button.disabled)
	assert_false(menu.daily_button.disabled)


func test_menu_daily_already_claimed_elsewhere_refreshes_quietly():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	fake.queue("daily_claim", Fakes.err("already claimed today", 409, 6))
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"can_claim": false, "next_claim_at": int(Time.get_unix_time_from_system()) + 600}))
	menu.daily_button.pressed.emit()
	await _frames(8)
	assert_eq(menu.status.text, "")
	assert_true(menu.daily_button.disabled)
	assert_string_contains(menu.daily_button.text, "come back in")


func test_menu_server_down_shows_error_and_daily_retry():
	fake.account_result = Fakes.network_down()
	fake.defaults["daily_status"] = Fakes.network_down()
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	assert_ne(menu.status.text, "")
	assert_eq(menu.daily_button.text, "Daily reward (retry)")
	assert_false(menu.daily_button.disabled, "stays usable")
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	menu.daily_button.pressed.emit()
	await _frames()
	assert_eq(fake.ids().count("daily_claim"), 0, "a retry reads status, it doesn't claim")
	assert_eq(menu.daily_button.text, "Daily reward: claim day 3 (+20 gold)")


func test_menu_stale_daily_status_backs_off_instead_of_polling():
	var now := int(Time.get_unix_time_from_system())
	# Not claimable, yet next_claim_at already passed: a server/clock disagreement.
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"can_claim": false, "next_claim_at": now - 10, "server_time": now}))
	var menu = add_child_autofree(MenuScene.instantiate())
	await wait_seconds(3.2)
	assert_lte(fake.ids().count("daily_status"), 2, "first read plus one refresh, then a 5 s wait")
	assert_eq(menu.daily_button.text, "Daily reward: available soon")
	assert_true(menu.daily_button.disabled)


func test_menu_error_clears_after_a_successful_refresh():
	fake.account_result = Fakes.network_down()
	fake.defaults["daily_status"] = Fakes.network_down()
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	assert_eq(menu.status.text, "Can't reach the server")
	fake.account_result = null
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	menu.refresh()
	await _frames()
	assert_eq(menu.status.text, "")
	assert_eq(menu.gold_label.text, "Gold: 42")


func test_menu_claim_message_survives_the_following_refresh():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	await _frames()
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": 62}))
	menu.daily_button.pressed.emit()
	await _frames(8)
	assert_eq(menu.status.text, "+20 gold, streak day 3")


func test_menu_buttons_navigate():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = add_child_autofree(MenuScene.instantiate())
	menu.play_button.pressed.emit()
	menu.season_button.pressed.emit()
	assert_eq(went, [Game.ROUND, Game.SEASON])


func test_menu_freed_mid_claim_is_not_resumed():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var menu = MenuScene.instantiate()
	add_child(menu)
	await _frames()
	fake.hold = true
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": 62}))
	menu.daily_button.pressed.emit()
	menu.free()
	fake.hold = false
	fake.release.emit()
	await _frames()
	assert_eq(fake.ids().count("daily_claim"), 1)
	pass_test("no errors from the freed menu")


# --- round ---------------------------------------------------------------

func _round(gold: int):
	var r = add_child_autofree(RoundScene.instantiate())
	await _frames(2)
	r.rules.gold = gold
	return r


func test_round_with_gold_submits_once_shows_rank_then_opens_panel():
	fake.queue("season_submit", Fakes.ok({"score": 12, "rank": 3, "submitted": 12, "ends_at": 100}))
	var r = await _round(12)
	watch_signals(r)
	r.finish_round()
	r.finish_round()
	assert_true(r.season_button.disabled, "no leaving while submitting")
	await _frames()
	assert_eq(fake.ids().count("season_submit"), 1)
	assert_eq(JSON.parse_string(fake.calls[0].payload), {"gold": 12.0})
	assert_eq(r.status_label.text, "Rank 3, season score 12")
	assert_signal_emitted(r, "submit_done")
	assert_eq(went, [])
	await wait_seconds(r.PANEL_DELAY + 0.2)
	assert_eq(went, [Game.SEASON])


func test_round_with_no_gold_skips_submit():
	var r = await _round(0)
	r.finish_round()
	await _frames()
	assert_eq(fake.ids(), [])
	assert_eq(r.status_label.text, "No gold this round, nothing to submit")


func test_round_submit_error_offers_retry_and_retry_succeeds():
	fake.queue("season_submit", Fakes.err("too many submits, wait 1 second", 429, 8))
	fake.queue("season_submit", Fakes.ok({"score": 5, "rank": 1, "ends_at": 100}))
	var r = await _round(5)
	r.finish_round()
	await _frames()
	assert_eq(r.status_label.text, "too many submits, wait 1 second")
	assert_true(r.retry_button.visible)
	assert_false(r.menu_button.disabled)
	r.retry_button.pressed.emit()
	await _frames()
	assert_eq(fake.ids().count("season_submit"), 2)
	assert_eq(r.status_label.text, "Rank 1, season score 5")
	r.retry_button.pressed.emit() # done: no third submit
	await _frames()
	assert_eq(fake.ids().count("season_submit"), 2)


func test_round_uncertain_submit_does_not_offer_retry():
	fake.queue("season_submit", Fakes.network_down())
	var r = await _round(5)
	r.finish_round()
	await _frames()
	assert_false(r.retry_button.visible, "a retry could double-count")
	assert_string_contains(r.status_label.text, "Open Season to check")


func test_leaving_before_the_panel_timer_cancels_it():
	fake.queue("season_submit", Fakes.ok({"score": 5, "rank": 1, "ends_at": 100}))
	var r = await _round(5)
	r.finish_round()
	await _frames()
	r.menu_button.pressed.emit()
	await wait_seconds(r.PANEL_DELAY + 0.2)
	assert_eq(went, [Game.MENU])


func test_round_freed_mid_submit_is_not_resumed():
	var r = RoundScene.instantiate()
	add_child(r)
	await _frames(2)
	r.rules.gold = 5
	fake.hold = true
	fake.queue("season_submit", Fakes.ok({"score": 5, "rank": 1}))
	r.finish_round()
	r.free()
	fake.hold = false
	fake.release.emit()
	await wait_seconds(0.3)
	assert_eq(went, [])


func test_pickups_after_the_round_ends_are_ignored():
	var r = await _round(0)
	var id: int = r.rules.add_nugget(r.rules.time)
	r.finish_round()
	r._on_nugget_body_entered(r.player, id)
	assert_eq(r.rules.gold, 0)


func test_pickup_by_the_player_counts_once():
	var r = await _round(0)
	var id: int = r.rules.add_nugget(r.rules.time)
	r._on_nugget_body_entered(r.player, id)
	r._on_nugget_body_entered(r.player, id)
	r._on_nugget_body_entered(autofree(Node2D.new()), id)
	assert_eq(r.rules.gold, 1)


func test_autoplay_round_collects_gold_and_submits():
	Game.settings.round_seconds = 10
	Game.settings.autoplay = true
	fake.defaults["season_submit"] = Fakes.ok({"score": 4, "rank": 1, "ends_at": 100})
	var r = add_child_autofree(RoundScene.instantiate())
	watch_signals(r)
	await wait_for_signal(r.round_finished, 13.0)
	assert_signal_emitted(r, "round_finished")
	assert_gt(r.rules.gold, 0, "the bot collected gold")
	assert_lte(r.rules.gold, RoundRules.spawn_count(10.0))
	await _frames()
	assert_eq(fake.ids().count("season_submit"), 1)
