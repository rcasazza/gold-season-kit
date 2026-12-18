extends GutTest

const Fakes = preload("res://test/fakes.gd")

var fake: Fakes.FakeClient
var sc: SeasonKitClient


func before_each():
	fake = Fakes.FakeClient.new()
	sc = SeasonKitClient.new(fake, Fakes.FakeSession.new())
	watch_signals(sc)


# --- positive: each method sends the right RPC and payload, returns data, emits its signal

func test_get_season_returns_data_and_emits():
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	var r := await sc.get_season()
	assert_eq(r.season_id, "gold_season_v1")
	assert_eq(fake.calls[0].payload, "{}")
	assert_signal_emitted(sc, "season_updated")
	assert_signal_not_emitted(sc, "request_failed")


func test_get_daily_returns_data_and_emits():
	fake.queue("daily_status", Fakes.ok(Fakes.daily()))
	var r := await sc.get_daily()
	assert_eq(int(r.next_reward), 20)
	assert_signal_emitted(sc, "daily_updated")


func test_submit_gold_sends_amount_without_retries():
	fake.queue("season_submit", Fakes.ok({"score": 35, "rank": 1, "season_id": "s", "ends_at": 1}))
	var r := await sc.submit_gold(5)
	assert_eq(int(r.score), 35)
	assert_eq(JSON.parse_string(fake.calls[0].payload), {"gold": 5.0})
	assert_false(fake.calls[0].auto_retry, "submit must not be retried by the adapter")
	await wait_process_frames(2)
	assert_true(fake.auto_retry, "auto_retry is restored after the request starts")
	assert_signal_emitted(sc, "score_submitted")


func test_submit_score_is_the_same_call_as_submit_gold():
	fake.queue("season_submit", Fakes.ok({"score": 7, "rank": 2, "season_id": "s", "ends_at": 1}))
	var r := await sc.submit_score(7)
	assert_eq(int(r.score), 7)
	assert_eq(fake.calls[0].id, "season_submit")
	assert_eq(JSON.parse_string(fake.calls[0].payload), {"gold": 7.0})
	assert_false(fake.calls[0].auto_retry, "submit_score must not be retried either")
	assert_signal_emitted(sc, "score_submitted")


func test_claim_reward_sends_id_with_retries():
	fake.queue("season_claim", Fakes.ok({"reward_id": "s:1", "granted": 500, "currency": "gold", "balance": 500}))
	var r := await sc.claim_reward("s:1")
	assert_eq(int(r.granted), 500)
	assert_eq(JSON.parse_string(fake.calls[0].payload), {"reward_id": "s:1"})
	assert_true(fake.calls[0].auto_retry)
	assert_signal_emitted_with_parameters(sc, "reward_claimed", [r])


func test_claim_daily():
	fake.queue("daily_claim", Fakes.ok({"granted": 10, "streak": 1, "currency": "gold", "balance": 10}))
	var r := await sc.claim_daily()
	assert_eq(int(r.streak), 1)
	assert_eq(fake.calls[0].payload, "{}")
	assert_signal_emitted(sc, "daily_claimed")


func test_null_balance_passes_through():
	fake.queue("season_claim", Fakes.ok({"reward_id": "s:1", "granted": 5, "currency": "gold", "balance": null}))
	var r := await sc.claim_reward("s:1")
	assert_null(r.balance)


# --- negative: server and network failures

func test_module_error_keeps_message_and_code():
	fake.queue("season_submit", Fakes.err("gold must be an integer from 1 to 50", 400, 3))
	var r := await sc.submit_gold(0)
	assert_eq(r, {"error": "gold must be an integer from 1 to 50", "code": 3, "http_status": 400})
	assert_signal_emitted_with_parameters(sc, "request_failed", ["gold must be an integer from 1 to 50"])
	assert_signal_emitted_with_parameters(sc, "request_error", ["season_submit", "", r])
	assert_signal_not_emitted(sc, "score_submitted")


func test_rate_limited_submit():
	fake.queue("season_submit", Fakes.err("too many submits, wait 1 second", 429, 8))
	var r := await sc.submit_gold(5)
	assert_eq(int(r.code), 8)


func test_network_failure_on_read_is_unavailable():
	fake.queue("season_info", Fakes.network_down())
	var r := await sc.get_season()
	assert_eq(r, {"error": "Can't reach the server", "code": 14, "http_status": 4})


func test_network_failure_on_submit_is_uncertain():
	fake.queue("season_submit", Fakes.network_down())
	var r := await sc.submit_gold(5)
	assert_true(r.uncertain)
	assert_eq(r.error, "Score may not have been saved; check your rank")


func test_network_failure_on_claim_is_not_uncertain():
	fake.queue("season_claim", Fakes.network_down())
	var r := await sc.claim_reward("s:1")
	assert_false(r.has("uncertain"))
	assert_eq(int(r.code), 14)


func test_already_claimed_after_a_retry():
	fake.queue("season_claim", Fakes.err("reward already claimed", 409, 6))
	var r := await sc.claim_reward("s:1")
	assert_eq(int(r.code), 6)
	assert_signal_emitted_with_parameters(sc, "request_error", ["season_claim", "s:1", r])


func test_gateway_error_page_is_unavailable():
	fake.queue("season_info", Fakes.err("Failed to decode JSON response", 502, -1))
	assert_eq(int((await sc.get_season()).code), 14)


func test_cancelled_request():
	fake.queue("season_info", Fakes.err("Request cancelled", -1, -1, true))
	var r := await sc.get_season()
	assert_eq(int(r.code), 1)


func test_unreadable_4xx_body_is_unexpected():
	fake.queue("season_info", Fakes.err("Failed to decode JSON response", 404, -1))
	assert_eq((await sc.get_season()).error, "Unexpected server response")


func test_missing_result_is_unexpected():
	assert_eq(int((await sc.get_season()).code), 13) # fake returns null


# --- negative: local argument checks (no request sent)

func test_submit_rejects_non_int():
	for value in [5.0, 5.7, "5", null, [5], {"gold": 5}]:
		var r := await sc.submit_gold(value)
		assert_eq(int(r.code), 3, str(value))
	assert_eq(fake.calls.size(), 0)


func test_submit_score_rejects_what_submit_gold_rejects():
	for value in [5.7, "5", null]:
		var r := await sc.submit_score(value)
		assert_eq(int(r.code), 3, str(value))
		assert_eq(r.error, "gold must be an integer")
	assert_eq(fake.calls.size(), 0)
	assert_signal_emit_count(sc, "request_failed", 3)
	assert_signal_not_emitted(sc, "score_submitted")


func test_submit_score_network_failure_is_uncertain():
	fake.queue("season_submit", Fakes.network_down())
	var r := await sc.submit_score(5)
	assert_true(r.get("uncertain", false))


func test_submit_boundaries_reach_the_server():
	for amount in [0, 1, 50, 51]:
		fake.queue("season_submit", Fakes.ok({"score": amount}))
		await sc.submit_gold(amount)
	assert_eq(fake.calls.map(func(c): return JSON.parse_string(c.payload).gold), [0.0, 1.0, 50.0, 51.0])


func test_claim_reward_rejects_empty_and_non_string():
	for value in ["", null, 5, {}]:
		var r := await sc.claim_reward(value)
		assert_eq(int(r.code), 3, str(value))
	assert_eq(fake.calls.size(), 0)


func test_no_session_or_client():
	var r := await SeasonKitClient.new(fake, null).get_season()
	assert_eq(int(r.code), 16)
	r = await SeasonKitClient.new(null, Fakes.FakeSession.new()).claim_daily()
	assert_eq(int(r.code), 16)


# --- concurrency

func test_double_claim_of_the_same_reward_is_refused():
	fake.hold = true
	fake.queue("season_claim", Fakes.ok({"reward_id": "s:1", "granted": 5}))
	sc.claim_reward("s:1")
	var second := await sc.claim_reward("s:1")
	assert_eq(int(second.code), 10)
	assert_eq(fake.calls.size(), 1)
	fake.release.emit()


func test_different_rewards_can_be_claimed_together():
	fake.hold = true
	sc.claim_reward("s:1")
	sc.claim_reward("s:2")
	await wait_process_frames(1)
	assert_eq(fake.calls.size(), 2)
	fake.release.emit()


func test_in_flight_guard_clears_after_completion():
	fake.queue("daily_claim", Fakes.err("daily reward already claimed today", 409, 6))
	await sc.claim_daily()
	fake.queue("daily_claim", Fakes.ok({"granted": 10}))
	assert_eq(int((await sc.claim_daily()).granted), 10)


func test_overlapping_reads_share_one_request():
	fake.hold = true
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	var results := []
	var collect = func(): results.append(await sc.get_season())
	collect.call()
	collect.call()
	await wait_process_frames(1)
	assert_eq(fake.calls.size(), 1)
	fake.release.emit()
	await wait_process_frames(2)
	assert_eq(results.size(), 2)
	assert_eq(results[0], results[1])
	assert_signal_emit_count(sc, "season_updated", 1)


func test_different_reads_run_in_parallel():
	fake.hold = true
	sc.get_season()
	sc.get_daily()
	await wait_process_frames(1)
	assert_eq(fake.ids(), ["season_info", "daily_status"])
	fake.release.emit()


# --- session handling

func test_refreshes_a_session_about_to_expire():
	sc.session.expires_in = 30
	fake.refresh_results = [Fakes.fresh_session("token-2")]
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	await sc.get_season()
	assert_eq(fake.refresh_calls, 1)
	assert_eq(fake.calls[0].token, "token-2")
	assert_signal_emitted(sc, "session_refreshed")


func test_skips_refresh_when_refresh_token_expired_and_lets_server_decide():
	sc.session.expires_in = 0
	sc.session.refresh_expired = true
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	assert_false((await sc.get_season()).has("error"))
	assert_eq(fake.refresh_calls, 0)


func test_failed_pre_refresh_still_sends():
	sc.session.expires_in = 0
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	assert_false((await sc.get_season()).has("error"))
	assert_eq(fake.calls.size(), 1)


func test_401_refreshes_and_retries_once():
	fake.queue("daily_claim", Fakes.err("Auth token invalid", 401, 16))
	fake.queue("daily_claim", Fakes.ok({"granted": 10}))
	fake.refresh_results = [Fakes.fresh_session("token-2")]
	var r := await sc.claim_daily()
	assert_eq(int(r.granted), 10)
	assert_eq(fake.calls.map(func(c): return c.token), ["token-1", "token-2"])
	assert_signal_not_emitted(sc, "session_expired")


func test_401_with_failed_refresh_expires_the_session():
	fake.queue("season_info", Fakes.err("Auth token invalid", 401, 16))
	var r := await sc.get_season()
	assert_eq(r, {"error": "Session expired, please log in again", "code": 16, "http_status": 401})
	assert_signal_emitted(sc, "session_expired")
	assert_eq(fake.calls.size(), 1)


func test_401_without_refresh_token():
	sc.session.refresh_token = ""
	fake.queue("season_info", Fakes.err("Auth token invalid", 401, 16))
	await sc.get_season()
	assert_eq(fake.refresh_calls, 0)
	assert_signal_emitted(sc, "session_expired")


func test_set_session():
	sc.set_session(Fakes.fresh_session("token-9"))
	fake.queue("season_info", Fakes.ok(Fakes.season()))
	await sc.get_season()
	assert_eq(fake.calls[0].token, "token-9")


# --- server clock

func test_offset_tracks_server_time():
	var now := Time.get_unix_time_from_system()
	assert_eq(sc.server_offset(), 0.0)
	fake.queue("season_info", Fakes.ok(Fakes.season({"server_time": int(now) + 3600})))
	await sc.get_season()
	assert_almost_eq(sc.server_offset(), 3600.0, 2.0)
	assert_almost_eq(float(sc.seconds_until(int(now) + 3700)), 100.0, 2.0)
	assert_lt(sc.seconds_until(int(now)), 0)


func test_offset_unchanged_by_responses_without_server_time():
	fake.queue("season_submit", Fakes.ok({"score": 1}))
	await sc.submit_gold(1)
	assert_eq(sc.server_offset(), 0.0)
