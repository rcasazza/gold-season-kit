extends GutTest

const Fakes = preload("res://test/fakes.gd")
const PanelScene = preload("res://addons/season_kit/season_panel.tscn")

var fake: Fakes.FakeClient
var sc: SeasonKitClient
var panel: SeasonKitPanel


func before_each():
	fake = Fakes.FakeClient.new()
	fake.defaults["season_info"] = Fakes.ok(Fakes.season())
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	sc = SeasonKitClient.new(fake, Fakes.FakeSession.new())
	panel = PanelScene.instantiate()
	add_child_autofree(panel)


func _setup_and_wait():
	panel.setup(sc)
	await wait_process_frames(3)


func _texts(container: Node) -> Array:
	var out := []
	for child in container.get_children():
		if child is Label:
			out.append(child.text)
		elif child is HBoxContainer:
			out.append(child.get_child(0).text)
	return out


func _claim_button(index := 0) -> Button:
	return panel.get_node("%PendingList").get_child(index).get_node("Claim")


func test_shows_loading_before_data():
	assert_eq(panel.get_node("%DailyButton").text, "Loading…")
	assert_true(panel.get_node("%DailyButton").disabled)


func test_setup_refreshes_and_renders():
	await _setup_and_wait()
	assert_eq(fake.ids(), ["season_info", "daily_status"])
	assert_eq(panel.get_node("%SeasonName").text, "gold_season_v1")
	assert_eq(panel.get_node("%MyRank").text, "You: rank 2, score 30")
	assert_eq(_texts(panel.get_node("%TopList")), ["1. ada  50", "2. me  30"])
	assert_eq(_texts(panel.get_node("%PendingList")), ["No rewards to claim"])
	assert_true(panel.get_node("%Countdown").text in ["Ends in 01:00:00", "Ends in 00:59:59", "Ends in 00:59:58"], panel.get_node("%Countdown").text)
	assert_eq(panel.get_node("%DailyButton").text, "Claim day 3: +20 gold")
	assert_false(panel.get_node("%DailyButton").disabled)
	assert_string_starts_with(panel.get_node("%DailyLabel").text, "Daily streak: day 2 (ends in ")
	assert_eq(panel.get_node("%Status").text, "")


func test_setup_before_entering_the_tree():
	var p: SeasonKitPanel = PanelScene.instantiate()
	p.setup(sc)
	assert_eq(fake.calls.size(), 0)
	add_child_autofree(p)
	await wait_process_frames(3)
	assert_eq(fake.ids(), ["season_info", "daily_status"])


func test_empty_leaderboard_and_no_score():
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"top": [], "me": null}))
	await _setup_and_wait()
	assert_eq(_texts(panel.get_node("%TopList")), ["No scores yet"])
	assert_eq(panel.get_node("%MyRank").text, "You: no score yet this season")


func test_null_rank_shows_a_dash():
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"me": {"rank": null, "score": 5}, "top": [{"rank": null, "username": "x", "score": 5}]}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%MyRank").text, "You: rank –, score 5")
	assert_eq(_texts(panel.get_node("%TopList")), ["–. x  5"])


func test_top_count_is_limited():
	var top := []
	for i in 30:
		top.append({"rank": i + 1, "username": "p%d" % i, "score": 100 - i})
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"top": top}))
	panel.top_count_shown = 5
	await _setup_and_wait()
	assert_eq(panel.get_node("%TopList").get_child_count(), 5)


func test_claim_disables_button_then_refreshes():
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward("s:1", 500), Fakes.reward("s:2", 75)]}))
	await _setup_and_wait()
	assert_eq(_texts(panel.get_node("%PendingList")), ["Rank 1 in gold_season_v1 (2026-12-17): 500 gold", "Rank 1 in gold_season_v1 (2026-12-17): 75 gold"])
	fake.hold = true
	fake.queue("season_claim", Fakes.ok({"reward_id": "s:1", "granted": 500, "currency": "gold", "balance": 500}))
	_claim_button(0).pressed.emit()
	await wait_process_frames(1)
	assert_true(_claim_button(0).disabled)
	assert_eq(_claim_button(0).text, "Claiming…")
	assert_false(_claim_button(1).disabled, "other rewards stay claimable")
	_claim_button(0).pressed.emit() # double tap: ignored
	await wait_process_frames(1)
	assert_eq(fake.ids().count("season_claim"), 1)
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward("s:2", 75)]}))
	fake.hold = false
	fake.release.emit()
	await wait_process_frames(4)
	assert_eq(panel.get_node("%Status").text, "+500 gold (balance 500)")
	assert_eq(_texts(panel.get_node("%PendingList")), ["Rank 1 in gold_season_v1 (2026-12-17): 75 gold"])


func test_claim_error_shows_message_and_reenables():
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward("s:1")]}))
	await _setup_and_wait()
	fake.queue("season_claim", Fakes.network_down())
	_claim_button().pressed.emit()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "Can't reach the server")
	assert_false(_claim_button().disabled)


func test_already_claimed_refreshes_quietly():
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward("s:1")]}))
	await _setup_and_wait()
	fake.queue("season_claim", Fakes.err("reward already claimed", 409, 6))
	fake.defaults["season_info"] = Fakes.ok(Fakes.season())
	var before := fake.calls.size()
	_claim_button().pressed.emit()
	await wait_process_frames(4)
	assert_eq(fake.ids().slice(before), ["season_claim", "season_info"])
	assert_eq(panel.get_node("%Status").text, "")
	assert_eq(_texts(panel.get_node("%PendingList")), ["No rewards to claim"])


func test_daily_claim_flow():
	await _setup_and_wait()
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": 30}))
	var tomorrow := int(Time.get_unix_time_from_system()) + 7200
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"can_claim": false, "claimed_today": true, "streak": 3, "next_claim_at": tomorrow}))
	panel.get_node("%DailyButton").pressed.emit()
	await wait_process_frames(1)
	assert_eq(panel.get_node("%DailyButton").text, "Claiming…")
	await wait_process_frames(4)
	assert_eq(panel.get_node("%Status").text, "+20 gold, streak day 3 (balance 30)")
	assert_string_starts_with(panel.get_node("%DailyButton").text, "Come back in 0")
	assert_true(panel.get_node("%DailyButton").disabled)


func test_overlapping_status_refresh_keeps_the_daily_button_busy():
	await _setup_and_wait()
	fake.hold = true
	panel.get_node("%DailyButton").pressed.emit()
	await wait_process_frames(1)
	panel._on_daily_updated(Fakes.daily()) # a refresh lands while the claim is running
	assert_eq(panel.get_node("%DailyButton").text, "Claiming…")
	assert_true(panel.get_node("%DailyButton").disabled)
	fake.hold = false
	fake.release.emit()


func test_daily_already_claimed_refreshes_quietly():
	await _setup_and_wait()
	fake.queue("daily_claim", Fakes.err("daily reward already claimed today", 409, 6))
	var before := fake.calls.size()
	panel.get_node("%DailyButton").pressed.emit()
	await wait_process_frames(4)
	assert_eq(fake.ids().slice(before), ["daily_claim", "daily_status"])
	assert_eq(panel.get_node("%Status").text, "")


func test_daily_claim_error_reenables():
	await _setup_and_wait()
	fake.queue("daily_claim", Fakes.network_down())
	panel.get_node("%DailyButton").pressed.emit()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "Can't reach the server")
	assert_false(panel.get_node("%DailyButton").disabled)


func test_server_down_keeps_panel_usable_and_recovers():
	fake.defaults["season_info"] = Fakes.network_down()
	fake.defaults["daily_status"] = Fakes.network_down()
	await _setup_and_wait()
	assert_eq(panel.get_node("%Status").text, "Can't reach the server")
	assert_false(panel.get_node("%RefreshButton").disabled)
	fake.defaults["season_info"] = Fakes.ok(Fakes.season())
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	panel.get_node("%RefreshButton").pressed.emit()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "", "new data clears the error")
	assert_eq(panel.get_node("%SeasonName").text, "gold_season_v1")


func test_failed_read_schedules_a_backoff_retry():
	fake.defaults["season_info"] = Fakes.network_down()
	await _setup_and_wait()
	assert_almost_eq(panel._season_refetch_at, sc.server_now() + 5.0, 1.5)
	fake.queue("season_info", Fakes.network_down())
	panel._season_refetch_at = sc.server_now() - 1
	panel._on_second()
	await wait_process_frames(3)
	assert_almost_eq(panel._season_refetch_at, sc.server_now() + 10.0, 1.5, "backoff doubles")


func test_countdown_at_zero_refetches_once_with_jitter_then_for_rewards():
	var now := int(Time.get_unix_time_from_system())
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"ends_at": now + 1}))
	await _setup_and_wait()
	assert_between(panel._season_refetch_at, now + 2.0, now + 6.0)
	panel._season_refetch_at = sc.server_now() - 0.1
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"ends_at": now + 61, "starts_at": now + 1}))
	var before := fake.calls.size()
	panel._on_second()
	panel._on_second()
	await wait_process_frames(3)
	assert_eq(fake.ids().slice(before), ["season_info"], "one fetch, not one per tick")
	assert_almost_eq(panel._reward_refetch_at, sc.server_now() + 15.0, 1.5, "a second fetch picks up rewards")


func test_stale_ends_at_backs_off():
	var now := int(Time.get_unix_time_from_system())
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"ends_at": now - 1}))
	await _setup_and_wait()
	assert_almost_eq(panel._season_refetch_at, now + 5.0, 1.5)
	assert_eq(panel.get_node("%Countdown").text, "Season ended, updating…")


func test_daily_refetches_when_the_next_claim_opens():
	var now := int(Time.get_unix_time_from_system())
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"can_claim": false, "next_claim_at": now + 100}))
	await _setup_and_wait()
	assert_between(panel._daily_refetch_at, now + 101.0, now + 105.0)


func test_score_submitted_refreshes():
	await _setup_and_wait()
	fake.queue("season_submit", Fakes.ok({"score": 40, "rank": 1}))
	var before := fake.calls.size()
	await sc.submit_gold(10)
	await wait_process_frames(3)
	assert_eq(fake.ids().slice(before), ["season_submit", "season_info", "daily_status"])


func test_hidden_panel_does_not_tick_or_fetch():
	panel.hide()
	await _setup_and_wait()
	assert_eq(fake.calls.size(), 0)
	assert_false(panel.is_processing())
	panel.show()
	await wait_process_frames(3)
	assert_true(panel.is_processing())
	assert_eq(fake.ids(), ["season_info", "daily_status"])


func test_close_hides_and_emits():
	watch_signals(panel)
	panel.get_node("%CloseButton").pressed.emit()
	assert_false(panel.visible)
	assert_signal_emitted(panel, "closed")


func test_freeing_the_panel_mid_request_is_safe():
	await _setup_and_wait()
	fake.hold = true
	panel.refresh()
	await wait_process_frames(1)
	panel.free()
	fake.hold = false
	fake.release.emit()
	await wait_process_frames(3)
	assert_eq(sc.get_signal_connection_list("season_updated").size(), 0)
	pass_test("no error after the panel was freed")


func test_setup_twice_moves_connections():
	await _setup_and_wait()
	var other := SeasonKitClient.new(fake, Fakes.FakeSession.new())
	panel.setup(other)
	assert_eq(sc.get_signal_connection_list("season_updated").size(), 0)
	assert_eq(other.get_signal_connection_list("season_updated").size(), 1)


func test_uses_the_response_currency():
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily({"currency": "gems"}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%DailyButton").text, "Claim day 3: +20 gems")


func test_refresh_after_claim_keeps_the_success_message_until_next_refresh():
	await _setup_and_wait()
	fake.queue("daily_claim", Fakes.ok({"granted": 20, "streak": 3, "currency": "gold", "balance": 30}))
	panel.get_node("%DailyButton").pressed.emit()
	await wait_process_frames(4)
	sc.get_season()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "+20 gold, streak day 3 (balance 30)")
	panel.refresh()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "")


func test_ignores_in_progress_errors():
	await _setup_and_wait()
	panel._on_request_error("season_claim", "x", {"error": "Request already in progress", "code": 10})
	assert_eq(panel.get_node("%Status").text, "")


# --- title export

func test_title_replaces_the_leaderboard_id():
	panel.title = "Weekly Gold"
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%SeasonName").text, "Weekly Gold")
	assert_eq(_texts(panel.get_node("%PendingList")), ["Rank 1 in Weekly Gold (2026-12-17): 500 gold"])


func test_setting_the_title_later_redraws():
	await _setup_and_wait()
	assert_eq(panel.get_node("%SeasonName").text, "gold_season_v1")
	panel.title = "Weekly Gold"
	assert_eq(panel.get_node("%SeasonName").text, "Weekly Gold")
	panel.title = ""
	assert_eq(panel.get_node("%SeasonName").text, "gold_season_v1", "an empty title shows the id again")


func test_title_before_data_and_without_a_season_id():
	assert_eq(panel.get_node("%SeasonName").text, "Season")
	panel.title = "Weekly Gold"
	assert_eq(panel.get_node("%SeasonName").text, "Weekly Gold")
	panel.title = ""
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"season_id": null}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%SeasonName").text, "Season", "a null id never shows as <null>")
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"season_id": ""}))
	panel.refresh()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%SeasonName").text, "Season")


# --- translations

func _with_translation(messages: Dictionary) -> Translation:
	var t := Translation.new()
	t.locale = "xx"
	for key in messages:
		t.add_message(key, messages[key])
	TranslationServer.add_translation(t)
	TranslationServer.set_locale("xx")
	return t


func _drop_translation(t: Translation, previous: String) -> void:
	TranslationServer.remove_translation(t)
	TranslationServer.set_locale(previous)


func test_strings_go_through_tr():
	var previous := TranslationServer.get_locale()
	var t := _with_translation({
		"You: rank %s, score %s": "Du: Platz %s, Punkte %s",
		"Claim day %s: +%s %s": "Tag %s holen: +%s %s",
		"Rank %s in %s (%s): %s %s": "Platz %s in %s (%s): %s %s",
		"Claim": "Holen",
		"Ends in %s": "Endet in %s",
		"Can't reach the server": "Server nicht erreichbar",
	})
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%MyRank").text, "Du: Platz 2, Punkte 30")
	assert_eq(panel.get_node("%DailyButton").text, "Tag 3 holen: +20 gold")
	assert_eq(_texts(panel.get_node("%PendingList")), ["Platz 1 in gold_season_v1 (2026-12-17): 500 gold"])
	assert_eq(_claim_button().text, "Holen")
	assert_string_starts_with(panel.get_node("%Countdown").text, "Endet in ")
	fake.defaults["season_info"] = Fakes.network_down()
	fake.defaults["daily_status"] = Fakes.network_down()
	panel.refresh()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "Server nicht erreichbar", "client messages are translated too")
	_drop_translation(t, previous)


func test_untranslated_server_messages_show_as_sent():
	fake.queue("season_claim", Fakes.err("reward not found", 404, 5))
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	_claim_button().pressed.emit()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%Status").text, "reward not found")


# --- small screens

func _long_name() -> String:
	return "W".repeat(128)


func test_fits_a_phone_portrait_screen_with_long_text():
	var rewards := []
	for i in 30:
		rewards.append(Fakes.reward("gold_season_v1:%d" % (1797465600 + i * 604800), 999999))
	panel.title = "A season title far too long to fit on one line of a phone"
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({
		"top": [{"rank": 1, "user_id": "u1", "username": _long_name(), "score": 999999999}],
		"pending_rewards": rewards,
	}))
	await _setup_and_wait()
	var min_size := panel.get_combined_minimum_size()
	assert_lte(min_size.x, 320.0, "width with a 128-character name")
	# 320 x 568 is the smallest common portrait phone screen (iPhone SE, 1st generation).
	assert_lte(min_size.y, 568.0, "height with 30 rewards")
	assert_eq(panel.get_node("%PendingList").get_parent().get_class(), "ScrollContainer")
	assert_eq(panel.get_node("%PendingList").get_child_count(), 30, "every reward is listed, inside the scroll")
	var row: Label = panel.get_node("%TopList").get_child(0)
	assert_eq(row.text_overrun_behavior, TextServer.OVERRUN_TRIM_ELLIPSIS)
	assert_string_contains(row.text, _long_name(), false)


func test_rewards_scroll_instead_of_pushing_the_daily_button_off_screen():
	var few: Vector2
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	few = panel.get_combined_minimum_size()
	var many := []
	for i in 50:
		many.append(Fakes.reward("gold_season_v1:%d" % (1797465600 + i), 10))
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": many}))
	panel.refresh()
	await wait_process_frames(3)
	assert_eq(panel.get_node("%PendingList").get_child_count(), 50)
	assert_eq(panel.get_combined_minimum_size(), few, "50 rewards need no more room than 1")


# --- review follow-ups

func test_title_names_only_the_current_seasons_rewards_and_rows_show_their_end_date():
	panel.title = "Weekly Gold"
	var old_week := Fakes.reward("gold_season_v1:1796860800", 300)
	old_week.ends_at = 1796860800
	var other_board := Fakes.reward("gold_season_old:1796256000", 75)
	other_board.season_id = "gold_season_old"
	other_board.ends_at = 1796256000
	var no_date := Fakes.reward("gold_season_v1:x", 25)
	no_date.ends_at = null
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [Fakes.reward(), old_week, other_board, no_date]}))
	await _setup_and_wait()
	assert_eq(_texts(panel.get_node("%PendingList")), [
		"Rank 1 in Weekly Gold (2026-12-17): 500 gold",
		"Rank 1 in Weekly Gold (2026-12-10): 300 gold",
		"Rank 1 in gold_season_old (2026-12-03): 75 gold",
		"Rank 1 in Weekly Gold (–): 25 gold",
	])


func test_a_translation_with_wrong_placeholders_falls_back_instead_of_breaking():
	var previous := TranslationServer.get_locale()
	var t := _with_translation({
		"You: rank %s, score %s": "Du: Platz %s",
		"Rank %s in %s (%s): %s %s": "Platz %s %s %s %s %s %s",
		"Claim day %s: +%s %s": "Tag holen",
		"No scores yet": "Noch keine Punkte",
	})
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"top": [], "pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	assert_eq(panel.get_node("%MyRank").text, "You: rank 2, score 30", "too few placeholders: original")
	assert_eq(_texts(panel.get_node("%PendingList")), ["Rank 1 in gold_season_v1 (2026-12-17): 500 gold"], "too many: original")
	assert_eq(panel.get_node("%DailyButton").text, "Claim day 3: +20 gold", "none: original")
	assert_eq(_texts(panel.get_node("%TopList")), ["Noch keine Punkte"], "good translations still apply")
	assert_string_starts_with(panel.get_node("%DailyLabel").text, "Daily streak: day 2 (ends in ")
	_drop_translation(t, previous)


func test_text_is_translated_once_not_twice():
	var previous := TranslationServer.get_locale()
	# If Godot's auto-translate also ran, "Saison" would become "TWICE".
	var t := _with_translation({"Weekly Gold": "Saison", "Claim": "Holen", "No scores yet": "Leer", "Saison": "TWICE", "Holen": "TWICE", "Leer": "TWICE"})
	panel.title = "Weekly Gold"
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"top": [], "pending_rewards": [Fakes.reward()]}))
	await _setup_and_wait()
	await wait_process_frames(2)
	assert_eq(panel.get_node("%SeasonName").text, "Saison")
	assert_eq(_claim_button().text, "Holen")
	for node in [panel.get_node("%SeasonName"), _claim_button(), panel.get_node("%TopList").get_child(0), panel.get_node("%PendingList").get_child(0).get_child(0)]:
		assert_eq(node.auto_translate_mode, Node.AUTO_TRANSLATE_MODE_DISABLED, str(node.name))
	_drop_translation(t, previous)

