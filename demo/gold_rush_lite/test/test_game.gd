extends GutTest

const Fakes = preload("res://test/fakes.gd")


func test_defaults():
	var s := Game.parse_settings({}, PackedStringArray())
	assert_eq(s.host, "127.0.0.1")
	assert_eq(s.port, 7350)
	assert_eq(s.round_seconds, 60)
	assert_false(s.autoplay)
	assert_eq(s.warnings, [])


func test_env_then_arguments():
	var s := Game.parse_settings({"NAKAMA_HOST": "10.0.0.2", "NAKAMA_PORT": "7450", "NAKAMA_SERVER_KEY": "k"},
		PackedStringArray(["--port=7550", "--autoplay", "--round-seconds=20", "--device-id=device-12345", "--profile=two", "--username=demo_player", "--rng-seed=7", "--expect-ends-at=100"]))
	assert_eq(s.host, "10.0.0.2")
	assert_eq(s.port, 7550, "arguments win over the environment")
	assert_eq(s.server_key, "k")
	assert_true(s.autoplay)
	assert_eq(s.round_seconds, 20)
	assert_eq(s.device_id, "device-12345")
	assert_eq(s.profile, "two")
	assert_eq(s.username, "demo_player")
	assert_eq(s.rng_seed, 7)
	assert_eq(s.expect_ends_at, 100)


func test_invalid_values_keep_defaults_with_warnings():
	var s := Game.parse_settings({"NAKAMA_PORT": "70000", "NAKAMA_SCHEME": "ftp"},
		PackedStringArray(["--round-seconds=4", "--device-id=short", "--rng-seed=x", "--nope=1", "stray"]))
	assert_eq(s.port, 7350)
	assert_eq(s.scheme, "http")
	assert_eq(s.round_seconds, 60)
	assert_eq(s.device_id, "")
	assert_eq(s.rng_seed, -1)
	assert_eq(s.warnings.size(), 7)


func test_round_seconds_bounds():
	assert_eq(Game.parse_settings({}, PackedStringArray(["--round-seconds=5"])).round_seconds, 5)
	assert_eq(Game.parse_settings({}, PackedStringArray(["--round-seconds=60"])).round_seconds, 60)
	assert_eq(Game.parse_settings({}, PackedStringArray(["--round-seconds=61"])).round_seconds, 60)


func test_wallet_gold():
	assert_eq(Game.wallet_gold("{\"gold\": 42}"), 42)
	assert_eq(Game.wallet_gold("{\"gold\": 42.0, \"gems\": 1}"), 42)
	assert_eq(Game.wallet_gold("{}"), 0)
	assert_eq(Game.wallet_gold(""), 0)
	assert_eq(Game.wallet_gold("not json"), 0)
	assert_eq(Game.wallet_gold(null), 0)
	assert_eq(Game.wallet_gold("[1]"), 0)


func test_device_id_is_saved_per_profile():
	var saved: Dictionary = Game.settings.duplicate()
	Game.settings.device_id = ""
	Game.settings.profile = "gut_a"
	DirAccess.remove_absolute("user://device_id_gut_a")
	var a1 := Game.device_id()
	assert_eq(Game.device_id(), a1, "stable across calls")
	Game.settings.profile = "gut_b"
	DirAccess.remove_absolute("user://device_id_gut_b")
	assert_ne(Game.device_id(), a1, "another profile gets another account")
	Game.settings.device_id = "fixed-device-1"
	assert_eq(Game.device_id(), "fixed-device-1")
	Game.settings = saved
	DirAccess.remove_absolute("user://device_id_gut_a")
	DirAccess.remove_absolute("user://device_id_gut_b")
	assert_gte(a1.length(), 10)


func test_session_expired_returns_to_login():
	var went := []
	Game.goto_hook = func(p): went.append(p)
	var fake := Fakes.FakeClient.new()
	Game.use_session(fake, Fakes.FakeSession.new())
	Game.kit.session_expired.emit()
	assert_eq(went, [Game.LOGIN])
	assert_eq(Game.login_message, "Session expired, please log in again")
	Game.goto_hook = Callable()
	Game.login_message = ""


func test_fetch_account():
	var fake := Fakes.FakeClient.new()
	Game.use_session(fake, Fakes.FakeSession.new())
	assert_eq(await Game.fetch_account(), {"username": "ada", "gold": 42})
	fake.account_result = Fakes.network_down()
	assert_eq(await Game.fetch_account(), {"error": "Can't reach the server"})


func test_an_old_kit_cannot_log_out_the_new_session():
	var went := []
	Game.goto_hook = func(p): went.append(p)
	Game.use_session(Fakes.FakeClient.new(), Fakes.FakeSession.new())
	var old_kit := Game.kit
	Game.use_session(Fakes.FakeClient.new(), Fakes.FakeSession.new())
	old_kit.session_expired.emit()
	assert_eq(went, [])
	Game.kit.session_expired.emit()
	assert_eq(went, [Game.LOGIN])
	Game.goto_hook = Callable()
	Game.login_message = ""


func _slow_five():
	await wait_process_frames(1)
	return 5


func _collect(v) -> void:
	_got.append(v)


var _got := []


func test_run_delivers_to_a_live_target():
	_got = []
	Game.run(_slow_five, _collect)
	await wait_process_frames(3)
	assert_eq(_got, [5])


class Sink extends Node:
	var got := []
	func take(v) -> void:
		got.append(v)


func test_run_skips_a_target_that_left_the_tree():
	var sink := Sink.new()
	add_child(sink)
	Game.run(_slow_five, sink.take)
	remove_child(sink)
	await wait_process_frames(3)
	assert_eq(sink.got, [])
	sink.free()


func test_make_client_logs_errors_only():
	# At the Nakama client's default level (DEBUG) it prints every request, session token included.
	var old_client = Game.client
	Nakama.logger._level = NakamaLogger.LOG_LEVEL.DEBUG
	Game.make_client()
	assert_eq(Nakama.logger._level, NakamaLogger.LOG_LEVEL.ERROR)
	assert_eq(Game.client.auto_retry_count, 2)
	Game.client = old_client
