extends GutTest

const Fakes = preload("res://test/fakes.gd")
const DirectorScript := preload("res://director.gd")
const PanelScene := preload("res://addons/season_kit/season_panel.tscn")


func test_director_is_idle_without_record_or_smoke():
	assert_eq(Director.mode, "")
	assert_false(Director.is_processing())


func test_reward_for_period_picks_the_matching_period():
	var pending := [Fakes.reward("s:100", 10), {"reward_id": "s:160", "ends_at": 160}]
	pending[0]["ends_at"] = 100
	assert_eq(DirectorScript.reward_for_period(pending, 160), "s:160")
	assert_eq(DirectorScript.reward_for_period(pending, 100), "s:100")


func test_reward_for_period_handles_no_match_and_bad_input():
	assert_eq(DirectorScript.reward_for_period([], 160), "")
	assert_eq(DirectorScript.reward_for_period([{"reward_id": "s:100", "ends_at": 100}], 160), "")
	assert_eq(DirectorScript.reward_for_period(null, 160), "")
	assert_eq(DirectorScript.reward_for_period(["junk", 3], 160), "")


func test_claim_button_finds_the_row_for_a_reward():
	var fake := Fakes.FakeClient.new()
	var r1 := Fakes.reward("s:100", 10)
	var r2 := Fakes.reward("s:160", 20)
	fake.defaults["season_info"] = Fakes.ok(Fakes.season({"pending_rewards": [r1, r2]}))
	fake.defaults["daily_status"] = Fakes.ok(Fakes.daily())
	var panel: SeasonKitPanel = add_child_autofree(PanelScene.instantiate())
	panel.setup(SeasonKitClient.new(fake, Fakes.FakeSession.new()))
	await wait_process_frames(4)
	var button := DirectorScript.claim_button(panel, "s:160")
	assert_not_null(button)
	assert_eq(button.text, "Claim")
	assert_null(DirectorScript.claim_button(panel, "s:999"))


func _kit() -> SeasonKitClient:
	return SeasonKitClient.new(Fakes.FakeClient.new(), Fakes.FakeSession.new())


func test_await_result_returns_the_success_data():
	var kit := _kit()
	(func(): await wait_process_frames(2); kit.daily_claimed.emit({"granted": 10})).call()
	var r: Dictionary = await Director.await_result(kit, kit.daily_claimed, "daily_claim", 5.0)
	assert_eq(r, {"granted": 10})


func test_await_result_returns_the_error_for_its_rpc_only():
	var kit := _kit()
	(func():
		await wait_process_frames(1)
		kit.request_error.emit("season_info", "", {"error": "other call"})
		await wait_process_frames(1)
		kit.request_error.emit("daily_claim", "", {"error": "Can't reach the server", "code": 14})).call()
	var r: Dictionary = await Director.await_result(kit, kit.daily_claimed, "daily_claim", 5.0)
	assert_eq(r, {"error": "Can't reach the server"})
	assert_eq(kit.request_error.get_connections().size(), 0, "handlers are disconnected")


func test_await_result_times_out():
	var kit := _kit()
	var r: Dictionary = await Director.await_result(kit, kit.daily_claimed, "daily_claim", 0.2)
	assert_eq(r, {"error": "timed out after 0 s"})
	assert_eq(kit.daily_claimed.get_connections().size(), 0, "handlers are disconnected")
