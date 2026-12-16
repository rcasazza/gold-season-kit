extends Node
## Headless check of every SeasonKitClient method against a running gold-season-kit stack
## in dev mode (per-minute test season). Exits 0 when everything passes, 1 otherwise.
##
##   NAKAMA_HOST=127.0.0.1 NAKAMA_PORT=7350 godot --headless --path godot
##
## Takes about 1 to 2 minutes, because it waits for a season reset to get a reward.

var _failures := 0
var _checks := 0


func _check(ok: bool, what: String, detail = "") -> void:
	_checks += 1
	if ok:
		print("PASS ", what)
	else:
		_failures += 1
		print("FAIL ", what, " ", detail)


func _env(name: String, fallback: String) -> String:
	var v := OS.get_environment(name)
	return v if v != "" else fallback


func _new_player(client) -> SeasonKitClient:
	var session = await client.authenticate_device_async("integration-" + str(Time.get_unix_time_from_system()) + "-" + str(randi()))
	if session.is_exception():
		print("FAIL login ", session.get_exception())
		get_tree().quit(1)
		return null
	return SeasonKitClient.new(client, session)


func _ready() -> void:
	var host := _env("NAKAMA_HOST", "127.0.0.1")
	var port := int(_env("NAKAMA_PORT", "7350"))
	var key := _env("NAKAMA_SERVER_KEY", "defaultkey")
	var client = Nakama.create_client(key, host, port, "http")
	var a := await _new_player(client)
	var b := await _new_player(client)
	var c3 := await _new_player(client)
	if a == null or b == null or c3 == null:
		return

	# get_season
	var info := await a.get_season()
	_check(not info.has("error") and info.has("ends_at") and info.me == null, "get_season for a new player", info)
	_check(info.get("season_id") == "gold_season_test_v1", "dev mode is on (per-minute test season)", info.get("season_id"))
	# Wait for a fresh period with at least 20 s left, so both submits land in it.
	if a.seconds_until(info.ends_at) < 20:
		await get_tree().create_timer(a.seconds_until(info.ends_at) + 2).timeout
		info = await a.get_season()

	# submit_gold
	var s := await a.submit_gold(10)
	_check(int(s.get("score", -1)) == 10 and int(s.get("rank", -1)) == 1, "submit_gold(10)", s)
	var quick := await a.submit_gold(5)
	_check(int(quick.get("code", 0)) == 8, "a second submit within 1 s is rate limited", quick)
	var bad := await b.submit_gold(51)
	_check(int(bad.get("code", 0)) == 3 and bad.error == "gold must be an integer from 1 to 50", "submit_gold(51) is rejected", bad)
	var sb := await b.submit_gold(5)
	_check(int(sb.get("rank", -1)) == 2, "player B ranks 2nd", sb)
	var ends_at := int(info.ends_at)

	# get_daily, claim_daily
	var d := await a.get_daily()
	_check(d.get("can_claim") == true and int(d.next_reward) == 10, "get_daily", d)
	var c := await a.claim_daily()
	_check(int(c.get("granted", 0)) == 10 and int(c.streak) == 1 and int(c.balance) == 10, "claim_daily", c)
	var again := await a.claim_daily()
	_check(int(again.get("code", 0)) == 6, "second claim_daily is already claimed", again)
	d = await a.get_daily()
	_check(d.get("claimed_today") == true and int(d.streak) == 1, "get_daily after claiming", d)

	# Wait for the reset; the server settles the season and writes rewards.
	print("waiting for the season reset (", a.seconds_until(ends_at), " s)…")
	await get_tree().create_timer(maxi(a.seconds_until(ends_at), 0) + 3).timeout
	var rewards := []
	for i in 10:
		info = await a.get_season()
		rewards = info.get("pending_rewards", [])
		if not rewards.is_empty():
			break
		await get_tree().create_timer(1.0).timeout
	_check(rewards.size() == 1 and int(rewards[0].gold) == 500, "pending reward after the reset", rewards)
	if rewards.is_empty():
		_finish()
		return
	var reward_id: String = rewards[0].reward_id

	# claim_reward
	var other := await c3.claim_reward(reward_id)
	_check(int(other.get("code", 0)) == 5, "a player with no reward for that season gets not found", other)
	var b_paid := await b.claim_reward(reward_id)
	_check(int(b_paid.get("granted", 0)) == 300, "player B claims their own 300 for the same season", b_paid)
	var malformed := await a.claim_reward("nope")
	_check(int(malformed.get("code", 0)) == 3, "malformed reward id is rejected", malformed)
	var paid := await a.claim_reward(reward_id)
	_check(int(paid.get("granted", 0)) == 500 and int(paid.balance) == 510, "claim_reward pays 500 (balance 510)", paid)
	var twice := await a.claim_reward(reward_id)
	_check(int(twice.get("code", 0)) == 6, "claim_reward again is already claimed", twice)
	info = await a.get_season()
	_check(info.pending_rewards.is_empty(), "no pending rewards after claiming", info.pending_rewards)

	# Invalid session: 401, no refresh token, session_expired.
	var broken := SeasonKitClient.new(client, NakamaSession.new("not-a-token"))
	var expired := [false]
	broken.session_expired.connect(func(): expired[0] = true)
	var r := await broken.get_season()
	_check(int(r.get("code", 0)) == 16 and expired[0], "an invalid session is reported as expired", r)

	# Server down: an error Dictionary, nothing thrown.
	var down_client = Nakama.create_client(key, host, 7999, "http")
	down_client.timeout = 1
	var down := SeasonKitClient.new(down_client, a.session)
	r = await down.get_season()
	_check(int(r.get("code", 0)) == 14 and r.error == "Can't reach the server", "server down gives an error Dictionary", r)
	r = await down.submit_gold(1)
	_check(r.get("uncertain") == true, "submit with the server down is marked uncertain", r)

	# The panel with real data.
	var panel: SeasonKitPanel = preload("res://addons/season_kit/season_panel.tscn").instantiate()
	add_child(panel)
	panel.setup(a)
	await get_tree().create_timer(1.5).timeout
	_check(panel.get_node("%SeasonName").text == "gold_season_test_v1", "panel shows the season", panel.get_node("%SeasonName").text)
	_check(panel.get_node("%DailyButton").text.begins_with("Come back in"), "panel daily button waits for tomorrow", panel.get_node("%DailyButton").text)
	panel.queue_free()
	_finish()


func _finish() -> void:
	print("%d/%d checks passed" % [_checks - _failures, _checks])
	get_tree().quit(1 if _failures > 0 else 0)
